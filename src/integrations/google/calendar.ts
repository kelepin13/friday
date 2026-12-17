import { Lang, messagesFor } from '../../i18n/messages';
import { CALENDAR_EVENTS_SCOPE, GoogleAccount } from './google-account';
import { randomUUID } from 'node:crypto';

export interface CalendarEvent {
  title: string;
  /** "09:00", or "All day" ("Seharian" in Indonesian) */
  start: string;
  end?: string;
  location?: string;
}

export interface NewCalendarEvent {
  title: string;
  /** Start and end as instants; `timeZone` is the zone the event is shown in. */
  start: Date;
  end: Date;
  timeZone: string;
  location?: string;
  description?: string;
  /** Guests get an email invitation from Google. */
  attendees?: string[];
  googleMeet?: boolean;
}

export interface CreatedCalendarEvent {
  id: string;
  link: string | null;
  meetLink: string | null;
}

export interface CalendarProvider {
  isConnected(): Promise<boolean>;
  eventsForDay(dayOffset: 0 | 1): Promise<CalendarEvent[]>;
  /** Whether the user granted the permission to create events. */
  canCreate?(): Promise<boolean>;
  createEvent?(event: NewCalendarEvent): Promise<CreatedCalendarEvent>;
}

export const CALENDAR_PROVIDER = Symbol('CALENDAR_PROVIDER');

/** "GMT+07:00" -> "+07:00" for a date in the given zone. */
export function utcOffset(date: Date, timeZone: string): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(date)
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-]\d{2}):?(\d{2})?/.exec(name ?? '');
  return m ? `${m[1]}:${m[2] ?? '00'}` : '+00:00';
}

/** Local calendar date (YYYY-MM-DD) `dayOffset` days from `now` in `timeZone`. */
export function localDate(now: Date, timeZone: string, dayOffset = 0): string {
  const shifted = new Date(now.getTime() + dayOffset * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(shifted);
}

interface GoogleEvent {
  status?: string;
  summary?: string;
  location?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: Array<{ self?: boolean; responseStatus?: string }>;
}

export class GoogleCalendar implements CalendarProvider {
  constructor(
    private readonly account: GoogleAccount,
    private readonly timezone: string,
    private readonly now: () => Date = () => new Date(),
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly lang: Lang = 'en',
  ) {}

  isConnected() {
    return this.account.isConnected();
  }

  async eventsForDay(dayOffset: 0 | 1): Promise<CalendarEvent[]> {
    const date = localDate(this.now(), this.timezone, dayOffset);
    const offset = utcOffset(new Date(`${date}T12:00:00Z`), this.timezone);
    const params = new URLSearchParams({
      timeMin: `${date}T00:00:00${offset}`,
      timeMax: `${date}T23:59:59${offset}`,
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '25',
      timeZone: this.timezone,
    });
    const token = await this.account.accessToken();
    const res = await this.fetchImpl(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Google Calendar error ${res.status}`);
    const body = (await res.json()) as { items?: GoogleEvent[] };
    return (body.items ?? [])
      .filter((e) => e.status !== 'cancelled')
      .filter((e) => !e.attendees?.some((a) => a.self && a.responseStatus === 'declined'))
      .map((e) => ({
        title: e.summary?.trim() || '(tanpa judul)',
        start: e.start?.dateTime ? this.clock(e.start.dateTime) : messagesFor(this.lang).allDay,
        end: e.end?.dateTime ? this.clock(e.end.dateTime) : undefined,
        location: e.location?.trim() || undefined,
      }));
  }

  canCreate(): Promise<boolean> {
    return this.account.hasScope(CALENDAR_EVENTS_SCOPE);
  }

  async createEvent(e: NewCalendarEvent): Promise<CreatedCalendarEvent> {
    const attendees = (e.attendees ?? []).map((email) => ({ email }));
    const params = new URLSearchParams({ conferenceDataVersion: '1', sendUpdates: attendees.length ? 'all' : 'none' });
    const token = await this.account.accessToken();
    const res = await this.fetchImpl(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${params}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        summary: e.title,
        location: e.location,
        description: e.description,
        start: { dateTime: e.start.toISOString(), timeZone: e.timeZone },
        end: { dateTime: e.end.toISOString(), timeZone: e.timeZone },
        attendees: attendees.length ? attendees : undefined,
        conferenceData: e.googleMeet ? { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } : undefined,
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Google Calendar error ${res.status}${res.status === 403 ? ': permission to create events not granted' : ''}${detail ? ` ${detail.slice(0, 200)}` : ''}`);
    }
    const body = (await res.json()) as { id: string; htmlLink?: string; hangoutLink?: string };
    return { id: body.id, link: body.htmlLink ?? null, meetLink: body.hangoutLink ?? null };
  }

  private clock(iso: string): string {
    const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: this.timezone }).format(
      new Date(iso),
    );
    return this.lang === 'id' ? time.replace(':', '.') : time;
  }
}
