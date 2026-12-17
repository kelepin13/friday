import { z } from 'zod';
import { GoogleAuthError } from '../../integrations/google/google-account';
import { describeWhen, fromLocal } from '../../reminders/time';
import { defineTool, Tool, ToolContext } from './tool';
import { resolveZone } from './time.tools';

const args = z
  .object({
    title: z.string().trim().min(1).max(200),
    start: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'use YYYY-MM-DDTHH:MM'),
    timezone: z.string().trim().max(60).optional(),
    duration_minutes: z.coerce.number().int().min(5).max(24 * 60).default(60),
    location: z.string().trim().max(300).optional(),
    description: z.string().trim().max(2000).optional(),
    attendees: z.array(z.string().trim().email()).max(10).default([]),
    google_meet: z.boolean().default(false),
  });
type Args = z.infer<typeof args>;

/** Start/end instants and the zone the event is written in. */
function times(a: Args, ctx: ToolContext): { start: Date; end: Date; zone: string } | { error: string } {
  const zone = resolveZone(a.timezone ?? '', ctx.timezone);
  if (!zone) return { error: `Unknown time zone "${a.timezone}".` };
  const start = fromLocal(a.start, zone);
  if (!start) return { error: `Could not read the start time "${a.start}".` };
  return { start, end: new Date(start.getTime() + a.duration_minutes * 60_000), zone };
}

/** "Mon 21 Dec, 07:30–08:30" in the user's zone. */
function span(start: Date, end: Date, ctx: ToolContext): string {
  const endClock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: ctx.timezone }).format(end);
  return `${describeWhen(start, ctx.timezone, ctx.messages.dateLocale)}–${endClock}`;
}

export const createCalendarEvent = defineTool({
  spec: {
    name: 'create_calendar_event',
    description:
      "Add an event to the user's Google Calendar (asks the user to confirm first). `start` is local wall-clock time in `timezone` " +
      "(default: the user's zone), so \"11:30 Sydney time\" is start ...T11:30 with timezone Sydney. Attendees receive an email invitation, " +
      'so only add people the user named. Set google_meet for a video call link.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        start: { type: 'string', description: 'YYYY-MM-DDTHH:MM local time in `timezone`.' },
        timezone: { type: 'string', description: "City or IANA zone of `start`. Default: the user's zone." },
        duration_minutes: { type: 'integer', description: 'Default 60.' },
        location: { type: 'string' },
        description: { type: 'string' },
        attendees: { type: 'array', items: { type: 'string' }, description: 'Email addresses to invite (they get an email).' },
        google_meet: { type: 'boolean', description: 'Add a Google Meet link.' },
      },
      required: ['title', 'start'],
    },
  },
  args,
  requiresConfirmation: true,
  async describe(a, ctx) {
    const t = times(a, ctx);
    if ('error' in t) return `${a.title} (${t.error})`;
    const extras: string[] = [];
    if (t.zone !== ctx.timezone) {
      const there = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: t.zone }).format(t.start);
      extras.push(`${there} ${a.timezone}`);
    }
    if (a.location) extras.push(a.location);
    if (a.google_meet) extras.push('Google Meet');
    if (a.attendees.length) extras.push(`${ctx.messages.dateLocale.startsWith('id') ? 'undang' : 'invite'} ${a.attendees.join(', ')}`);
    return ctx.messages.createEventDescribe(a.title, span(t.start, t.end, ctx), extras);
  },
  async run(a, ctx) {
    const { calendar } = ctx;
    if (!calendar?.createEvent) return { error: 'Google Calendar is not set up in .env.' };
    try {
      if (!(await calendar.isConnected())) return { error: 'Google Calendar is not connected yet. The user can send /google.' };
      if (calendar.canCreate && !(await calendar.canCreate())) return { error: ctx.messages.calendarWriteNeeded };
      const t = times(a, ctx);
      if ('error' in t) return t;
      if (t.start.getTime() < ctx.now().getTime() - 60_000) return { error: 'That time is in the past.' };
      const created = await calendar.createEvent({
        title: a.title,
        start: t.start,
        end: t.end,
        timeZone: t.zone,
        location: a.location,
        description: a.description,
        attendees: a.attendees,
        googleMeet: a.google_meet,
      });
      return { created: true, title: a.title, when: span(t.start, t.end, ctx), link: created.link, meet_link: created.meetLink };
    } catch (err) {
      return { error: err instanceof GoogleAuthError ? err.message : `Could not create the event: ${(err as Error).message}` };
    }
  },
});

export const CALENDAR_TOOLS: Tool[] = [createCalendarEvent];
