import { AgentService } from '../agent/agent.service';
import { localDate } from '../integrations/google/calendar';
import { JobStore } from '../jobs/job-store';
import { JobApplication, OPEN_JOB_STATUSES } from '../memory/memory.store';
import { Lang, messagesFor } from '../i18n/messages';

const STALE_DAYS = 21;

export interface WeeklyData {
  from: string;
  to: string;
  sent_this_week: Array<{ company: string; role: string }>;
  open: number;
  interviewing: number;
  offers: number;
  rejected_this_week: Array<{ company: string; role: string }>;
  total_tracked: number;
  due_next_week: Array<{ company: string; role: string; next_action: string | null; due: string }>;
  no_news: Array<{ company: string; role: string; status: string; days_since_update: number }>;
}

const shift = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Sunday evening summary of the job hunt: numbers for the week, what's due next, what has gone quiet. */
export class WeeklyReportService {
  constructor(
    private readonly agent: AgentService,
    private readonly jobs: () => JobStore,
    private readonly timezone: string,
    private readonly now: () => Date = () => new Date(),
    private readonly lang: Lang = 'en',
    private readonly log: (msg: string) => void = () => {},
  ) {}

  async gather(): Promise<WeeklyData> {
    const today = localDate(this.now(), this.timezone);
    const from = shift(today, -6);
    const nextWeek = shift(today, 7);
    const all = await this.jobs().listJobs({});
    const updatedOn = (j: JobApplication) => localDate(j.updatedAt, this.timezone);
    const brief = (j: JobApplication) => ({ company: j.company, role: j.role });
    const open = all.filter((j) => OPEN_JOB_STATUSES.includes(j.status));
    const daysSince = (j: JobApplication) => Math.floor((this.now().getTime() - j.updatedAt.getTime()) / 86_400_000);

    return {
      from,
      to: today,
      sent_this_week: all.filter((j) => j.appliedOn && j.appliedOn >= from && j.appliedOn <= today).map(brief),
      open: open.length,
      interviewing: open.filter((j) => j.status === 'screening' || j.status === 'interviewing').length,
      offers: open.filter((j) => j.status === 'offer').length,
      rejected_this_week: all.filter((j) => j.status === 'rejected' && updatedOn(j) >= from).map(brief),
      total_tracked: all.length,
      due_next_week: open
        .filter((j) => j.nextActionOn && j.nextActionOn > today && j.nextActionOn <= nextWeek)
        .sort((a, b) => a.nextActionOn!.localeCompare(b.nextActionOn!))
        .map((j) => ({ ...brief(j), next_action: j.nextAction, due: j.nextActionOn! })),
      no_news: open
        .filter((j) => ['applied', 'screening', 'interviewing'].includes(j.status) && daysSince(j) >= STALE_DAYS)
        .sort((a, b) => daysSince(b) - daysSince(a))
        .map((j) => ({ ...brief(j), status: j.status, days_since_update: daysSince(j) })),
    };
  }

  async compose(chatId: string): Promise<string> {
    const m = messagesFor(this.lang);
    let data: WeeklyData;
    try {
      data = await this.gather();
    } catch (err) {
      this.log(`Weekly report: job tracker unavailable: ${(err as Error).message}`);
      return m.weeklyUnavailable;
    }
    const { userTitle } = await this.agent.persona();
    const written = await this.agent.compose(chatId, `${m.weeklyInstruction}\n\n${JSON.stringify(data)}`);
    return written ?? weeklyTemplate(data, userTitle, this.lang);
  }
}

/** Plain fallback when the model is unavailable. */
export function weeklyTemplate(d: WeeklyData, userTitle: string, lang: Lang = 'en'): string {
  const m = messagesFor(lang);
  const lines = [m.weeklyTitle(userTitle, d.from, d.to), '', m.weeklyNumbers(d.sent_this_week.length, d.open, d.interviewing, d.offers, d.rejected_this_week.length)];
  if (!d.sent_this_week.length) lines.push(m.weeklyNoActivity);
  if (d.due_next_week.length) {
    lines.push('', m.weeklyDueHeader, ...d.due_next_week.map((j) => `- ${j.due} ${j.company} (${j.role})${j.next_action ? `: ${j.next_action}` : ''}`));
  }
  if (d.no_news.length) {
    lines.push('', m.weeklyStaleHeader, ...d.no_news.slice(0, 5).map((j) => `- ${j.company} (${j.role}), ${j.days_since_update}d`));
  }
  return lines.join('\n');
}
