import { AgentService } from '../agent/agent.service';
import { CalendarEvent, CalendarProvider, localDate } from '../integrations/google/calendar';
import { MailProvider } from '../integrations/google/gmail';
import { MemoryStore } from '../memory/memory.store';
import { JobStore, localJobStore } from '../jobs/job-store';
import { JobEmailFinding, scanJobEmails } from '../jobs/job-emails';
import { GoogleAuthError } from '../integrations/google/google-account';
import { DayForecast, WeatherProvider } from '../integrations/weather';
import { Lang, Messages, messagesFor } from '../i18n/messages';

export type CalendarStatus = 'ok' | 'not_configured' | 'not_connected' | 'error';

export interface BriefingEmails {
  unread: number;
  /** The newest few: sender and subject only. */
  latest: Array<{ from: string; subject: string }>;
}

export interface BriefingData {
  date: string;
  weather: DayForecast | null;
  events: CalendarEvent[];
  calendar: CalendarStatus;
  calendarError?: string;
  /** Present only when Gmail is connected and readable. */
  emails?: BriefingEmails;
  reminders_today?: Array<{ time: string; text: string }>;
  job_follow_ups?: Array<{ id: string; company: string; role: string; next_action: string | null; due: string | null }>;
  /** Job-related emails from the last day, matched to tracked applications. */
  job_emails?: Array<Pick<JobEmailFinding, 'kind' | 'subject' | 'suggested_status'> & { company: string | null; role: string | null; from: string }>;
}

/** Optional extras the briefing can include. */
type ListOf<K extends keyof BriefingData> = NonNullable<BriefingData[K]>;

export interface BriefingExtras {
  mail?: MailProvider | null;
  store?: MemoryStore;
  /** Where job applications live. Default: the store's own table. */
  jobs?: JobStore;
}

const UNREAD_QUERY = 'is:unread category:primary newer_than:1d';

/** "Budi Santoso <budi@x.com>" -> "Budi Santoso"; a bare address stays as it is. */
export function senderName(from: string): string {
  const m = /^\s*"?([^"<]*?)"?\s*<[^>]+>\s*$/.exec(from);
  return (m && m[1].trim()) || from.replace(/[<>]/g, '').trim();
}

/** Morning briefing: today's weather and Google Calendar, written by Friday (template if the model is down). */
export class BriefingService {
  constructor(
    private readonly agent: AgentService,
    private readonly weather: WeatherProvider,
    private readonly calendar: CalendarProvider | null,
    private readonly timezone: string,
    private readonly now: () => Date = () => new Date(),
    private readonly log: (msg: string) => void = () => {},
    private readonly lang: Lang = 'en',
    private readonly extras: BriefingExtras = {},
  ) {}

  async gather(chatId?: string): Promise<BriefingData> {
    const date = new Intl.DateTimeFormat(messagesFor(this.lang).dateLocale, { dateStyle: 'full', timeZone: this.timezone }).format(this.now());
    const [weather, cal, emails, reminders, followUps, jobEmails] = await Promise.all([
      this.weather.forecast(0).catch((err: Error) => {
        this.log(`Weather unavailable: ${err.message}`);
        return null;
      }),
      this.calendarToday(),
      this.unreadEmails(),
      this.remindersToday(chatId),
      this.jobFollowUps(),
      this.jobEmails(),
    ]);
    return {
      date, weather, ...cal, ...(emails ? { emails } : {}), reminders_today: reminders, job_follow_ups: followUps,
      ...(jobEmails.length ? { job_emails: jobEmails } : {}),
    };
  }

  async compose(chatId: string): Promise<string> {
    const data = await this.gather(chatId);
    const { userTitle } = await this.agent.persona();
    const written = await this.agent.compose(chatId, `${messagesFor(this.lang).briefingInstruction}\n\n${JSON.stringify(data)}`);
    return written ?? briefingTemplate(data, userTitle, this.lang);
  }

  private async unreadEmails(): Promise<BriefingEmails | null> {
    const mail = this.extras.mail;
    if (!mail) return null;
    try {
      if (!(await mail.isReady())) return null;
      const found = await mail.search(UNREAD_QUERY, 5);
      return { unread: found.estimatedTotal, latest: found.messages.map((e) => ({ from: senderName(e.from), subject: e.subject })) };
    } catch (err) {
      this.log(`Gmail unavailable: ${(err as Error).message}`);
      return null;
    }
  }

  private async remindersToday(chatId?: string): Promise<ListOf<'reminders_today'>> {
    if (!this.extras.store || !chatId) return [];
    const today = localDate(this.now(), this.timezone);
    const all = await this.extras.store.listReminders(chatId).catch(() => []);
    const clock = (d: Date) =>
      new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: this.timezone }).format(d);
    return all.filter((r) => localDate(r.dueAt, this.timezone) === today).map((r) => ({ time: clock(r.dueAt), text: r.text }));
  }

  private get jobs(): JobStore | null {
    return this.extras.jobs ?? (this.extras.store ? localJobStore(this.extras.store) : null);
  }

  private async jobEmails(): Promise<ListOf<'job_emails'>> {
    const { mail } = this.extras;
    const jobs = this.jobs;
    if (!mail || !jobs) return [];
    try {
      if (!(await mail.isReady())) return [];
      const found = await scanJobEmails(mail, jobs, 1);
      return found.map((f) => ({
        kind: f.kind, subject: f.subject, from: senderName(f.from), suggested_status: f.suggested_status,
        company: f.application?.company ?? null, role: f.application?.role ?? null,
      }));
    } catch (err) {
      this.log(`Job emails unavailable: ${(err as Error).message}`);
      return [];
    }
  }

  private async jobFollowUps(): Promise<ListOf<'job_follow_ups'>> {
    if (!this.jobs) return [];
    const jobs = await this.jobs.listJobs({ followUpBy: localDate(this.now(), this.timezone) }).catch((err: Error) => {
      this.log(`Job tracker unavailable: ${err.message}`);
      return [];
    });
    return jobs.map((j) => ({ id: String(j.id), company: j.company, role: j.role, next_action: j.nextAction, due: j.nextActionOn }));
  }

  private async calendarToday(): Promise<Pick<BriefingData, 'events' | 'calendar' | 'calendarError'>> {
    if (!this.calendar) return { events: [], calendar: 'not_configured' };
    try {
      if (!(await this.calendar.isConnected())) return { events: [], calendar: 'not_connected' };
      return { events: await this.calendar.eventsForDay(0), calendar: 'ok' };
    } catch (err) {
      this.log(`Calendar unavailable: ${(err as Error).message}`);
      const m = messagesFor(this.lang);
      const message = err instanceof GoogleAuthError ? m.googleError[err.code] : m.calendarUnavailable;
      return { events: [], calendar: 'error', calendarError: message };
    }
  }
}

/** Plain fallback used when the model is unavailable (e.g. free quota used up). */
export function briefingTemplate(data: BriefingData, userTitle: string, lang: Lang = 'en'): string {
  const m: Messages = messagesFor(lang);
  const lines = [m.goodMorning(userTitle, data.date), ''];
  const w = data.weather;
  lines.push(w ? m.weatherLine(w.place, w.description, w.tempMin, w.tempMax, w.rainChance, w.rainyHours) : m.weatherUnavailable);
  lines.push('');
  switch (data.calendar) {
    case 'ok':
      if (data.events.length === 0) lines.push(m.noEventsToday);
      else {
        lines.push(m.eventsHeader);
        for (const e of data.events) {
          const time = e.end ? `${e.start}–${e.end}` : e.start;
          lines.push(`- ${time} ${e.title}${e.location ? ` (${e.location})` : ''}`);
        }
      }
      break;
    case 'not_connected':
      lines.push(m.calendarNotConnected);
      break;
    case 'not_configured':
      lines.push(m.calendarNotConfigured);
      break;
    case 'error':
      lines.push(data.calendarError ?? m.calendarUnavailable);
  }
  if (data.emails) {
    lines.push('');
    lines.push(data.emails.unread ? m.emailsLine(data.emails.unread, [...new Set(data.emails.latest.map((e) => e.from))].slice(0, 3)) : m.noUnreadEmail);
  }
  if (data.reminders_today?.length) {
    lines.push('', m.remindersTodayHeader, ...data.reminders_today.map((r) => `- ${r.time} ${r.text}`));
  }
  if (data.job_emails?.length) {
    lines.push('', m.jobEmailsHeader, ...data.job_emails.map((e) => `- ${e.company ?? e.from}: ${m.jobEmailKindLabel[e.kind]}${e.suggested_status ? ` → ${m.jobStatusLabel[e.suggested_status]}?` : ''}`));
  }
  if (data.job_follow_ups?.length) {
    lines.push('', m.followUpsHeader, ...data.job_follow_ups.map((j) => `- ${j.company} (${j.role})${j.next_action ? `: ${j.next_action}` : ''}${j.due ? ` [${j.due}]` : ''}`));
  }
  return lines.join('\n');
}
