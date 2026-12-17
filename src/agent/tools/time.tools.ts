import { z } from 'zod';
import { localDate } from '../../integrations/google/calendar';
import { fromLocal, toLocal } from '../../reminders/time';
import { defineTool, Tool } from './tool';

/** Common city names -> IANA zones, so the model (and the user) can say "Sydney" instead of "Australia/Sydney". */
const CITY_ZONES: Record<string, string> = {
  jakarta: 'Asia/Jakarta', tangerang: 'Asia/Jakarta', bandung: 'Asia/Jakarta', surabaya: 'Asia/Jakarta', indonesia: 'Asia/Jakarta', wib: 'Asia/Jakarta',
  bali: 'Asia/Makassar', makassar: 'Asia/Makassar', wita: 'Asia/Makassar', jayapura: 'Asia/Jayapura', wit: 'Asia/Jayapura',
  singapore: 'Asia/Singapore', 'kuala lumpur': 'Asia/Kuala_Lumpur', malaysia: 'Asia/Kuala_Lumpur', manila: 'Asia/Manila', bangkok: 'Asia/Bangkok',
  'ho chi minh': 'Asia/Ho_Chi_Minh', 'hong kong': 'Asia/Hong_Kong', taipei: 'Asia/Taipei', taiwan: 'Asia/Taipei', tokyo: 'Asia/Tokyo', japan: 'Asia/Tokyo',
  seoul: 'Asia/Seoul', beijing: 'Asia/Shanghai', shanghai: 'Asia/Shanghai', china: 'Asia/Shanghai', india: 'Asia/Kolkata', delhi: 'Asia/Kolkata',
  mumbai: 'Asia/Kolkata', bangalore: 'Asia/Kolkata', dubai: 'Asia/Dubai', riyadh: 'Asia/Riyadh', jeddah: 'Asia/Riyadh', 'saudi arabia': 'Asia/Riyadh',
  cairo: 'Africa/Cairo', egypt: 'Africa/Cairo',
  sydney: 'Australia/Sydney', melbourne: 'Australia/Melbourne', canberra: 'Australia/Sydney', brisbane: 'Australia/Brisbane', perth: 'Australia/Perth',
  adelaide: 'Australia/Adelaide', auckland: 'Pacific/Auckland', 'new zealand': 'Pacific/Auckland',
  london: 'Europe/London', uk: 'Europe/London', dublin: 'Europe/Dublin', ireland: 'Europe/Dublin', lisbon: 'Europe/Lisbon', porto: 'Europe/Lisbon', portugal: 'Europe/Lisbon',
  amsterdam: 'Europe/Amsterdam', rotterdam: 'Europe/Amsterdam', utrecht: 'Europe/Amsterdam', eindhoven: 'Europe/Amsterdam', netherlands: 'Europe/Amsterdam',
  berlin: 'Europe/Berlin', munich: 'Europe/Berlin', hamburg: 'Europe/Berlin', cologne: 'Europe/Berlin', frankfurt: 'Europe/Berlin', ulm: 'Europe/Berlin', germany: 'Europe/Berlin',
  warsaw: 'Europe/Warsaw', krakow: 'Europe/Warsaw', 'kraków': 'Europe/Warsaw', wroclaw: 'Europe/Warsaw', poland: 'Europe/Warsaw',
  paris: 'Europe/Paris', france: 'Europe/Paris', brussels: 'Europe/Brussels', madrid: 'Europe/Madrid', barcelona: 'Europe/Madrid', spain: 'Europe/Madrid',
  rome: 'Europe/Rome', milan: 'Europe/Rome', zurich: 'Europe/Zurich', vienna: 'Europe/Vienna', stockholm: 'Europe/Stockholm', copenhagen: 'Europe/Copenhagen',
  oslo: 'Europe/Oslo', helsinki: 'Europe/Helsinki', prague: 'Europe/Prague', istanbul: 'Europe/Istanbul',
  'new york': 'America/New_York', boston: 'America/New_York', toronto: 'America/Toronto', chicago: 'America/Chicago', austin: 'America/Chicago',
  denver: 'America/Denver', 'los angeles': 'America/Los_Angeles', 'san francisco': 'America/Los_Angeles', seattle: 'America/Los_Angeles',
  vancouver: 'America/Vancouver', 'sao paulo': 'America/Sao_Paulo', 'mexico city': 'America/Mexico_City',
  utc: 'UTC', gmt: 'UTC',
};

/** A city name, country or IANA zone -> an IANA zone, or null when unknown. */
export function resolveZone(input: string, fallback?: string): string | null {
  const key = input.trim().toLowerCase();
  if (!key) return fallback ?? null;
  if (CITY_ZONES[key]) return CITY_ZONES[key];
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: input.trim() }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** "+11:00" style offset of a zone at an instant. */
function offsetLabel(at: Date, zone: string): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
  return (name ?? 'GMT').replace('GMT', 'UTC') || 'UTC';
}

function describe(at: Date, zone: string, label?: string) {
  const local = toLocal(at, zone);
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: zone }).format(at);
  return { place: label ?? zone, zone, date: local.slice(0, 10), weekday, time: local.slice(11, 16), utc_offset: offsetLabel(at, zone) };
}

const zoneList = z.array(z.string().trim().min(1).max(60)).min(1).max(8);

export const convertTime = defineTool({
  spec: {
    name: 'convert_time',
    description:
      'Convert a clock time between time zones, e.g. "11:30 Sydney time in Jakarta" or "9am in Amsterdam for me". ' +
      'Zones can be city names (Sydney, Amsterdam, Warsaw, Lisbon…) or IANA names. Daylight saving is handled.',
    parameters: {
      type: 'object',
      properties: {
        time: { type: 'string', description: 'HH:MM, 24-hour.' },
        date: { type: 'string', description: 'YYYY-MM-DD in the source zone. Default: today there.' },
        from_zone: { type: 'string', description: "Zone the time is in. Default: the user's timezone." },
        to_zones: { type: 'array', items: { type: 'string' }, description: "Zones to convert to. Default: the user's timezone." },
      },
      required: ['time'],
    },
  },
  args: z.object({
    time: z.string().trim().regex(/^([01]?\d|2[0-3])[:.][0-5]\d$/, 'use HH:MM'),
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD').optional(),
    from_zone: z.string().trim().max(60).optional(),
    to_zones: zoneList.optional(),
  }),
  async run({ time, date, from_zone, to_zones }, { timezone, now }) {
    const from = resolveZone(from_zone ?? '', timezone);
    if (!from) return { error: `Unknown time zone "${from_zone}". Use a city or an IANA name like Europe/Amsterdam.` };
    const targets = (to_zones?.length ? to_zones : [timezone]).map((z) => ({ input: z, zone: resolveZone(z) }));
    const unknown = targets.filter((t) => !t.zone).map((t) => t.input);
    if (unknown.length) return { error: `Unknown time zone(s): ${unknown.join(', ')}.` };

    const day = date ?? localDate(now(), from);
    const [h, m] = time.split(/[:.]/);
    const at = fromLocal(`${day}T${h.padStart(2, '0')}:${m}`, from);
    if (!at) return { error: `Invalid date or time: ${day} ${time}` };
    return {
      from: describe(at, from, from_zone || undefined),
      to: targets.map((t) => describe(at, t.zone!, t.input)),
    };
  },
});

export const findMeetingTime = defineTool({
  spec: {
    name: 'find_meeting_time',
    description:
      'Suggest meeting times that fall inside working hours for everyone, across time zones ' +
      '("when can I call someone in Sydney and someone in Amsterdam?"). The user\'s own zone is always included.',
    parameters: {
      type: 'object',
      properties: {
        zones: { type: 'array', items: { type: 'string' }, description: "Other people's cities or IANA zones." },
        date: { type: 'string', description: "First day to check, YYYY-MM-DD in the user's zone. Default: tomorrow." },
        days: { type: 'integer', description: 'How many days to check (1–7). Default 3.' },
        duration_minutes: { type: 'integer', description: 'Default 30.' },
        start_hour: { type: 'integer', description: 'Earliest local hour acceptable for everyone. Default 8.' },
        end_hour: { type: 'integer', description: 'Latest local hour the meeting must end by. Default 20.' },
        include_weekends: { type: 'boolean', description: 'Default false.' },
      },
      required: ['zones'],
    },
  },
  args: z.object({
    zones: zoneList,
    date: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    days: z.coerce.number().int().min(1).max(7).default(3),
    duration_minutes: z.coerce.number().int().min(15).max(240).default(30),
    start_hour: z.coerce.number().int().min(0).max(23).default(8),
    end_hour: z.coerce.number().int().min(1).max(24).default(20),
    include_weekends: z.boolean().default(false),
  }),
  async run(a, { timezone, now }) {
    const zones = [{ input: 'you', zone: timezone }, ...a.zones.map((z) => ({ input: z, zone: resolveZone(z) }))];
    const unknown = zones.filter((z) => !z.zone).map((z) => z.input);
    if (unknown.length) return { error: `Unknown time zone(s): ${unknown.join(', ')}.` };
    if (a.end_hour <= a.start_hour) return { error: 'end_hour must be after start_hour' };

    const firstDay = a.date ?? localDate(now(), timezone, 1);
    const start = fromLocal(`${firstDay}T00:00`, timezone);
    if (!start) return { error: `Invalid date ${firstDay}` };

    const minuteOfDay = (at: Date, zone: string) => {
      const t = toLocal(at, zone);
      return Number(t.slice(11, 13)) * 60 + Number(t.slice(14, 16));
    };
    const isWeekend = (at: Date, zone: string) => ['Sat', 'Sun'].includes(new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: zone }).format(at));

    const slots: Array<{ start: Date; score: number }> = [];
    const step = 30 * 60_000;
    const lastStart = start.getTime() + a.days * 86_400_000;
    for (let t = start.getTime(); t < lastStart; t += step) {
      const s = new Date(t);
      if (s.getTime() < now().getTime()) continue;
      const e = new Date(t + a.duration_minutes * 60_000);
      const ok = zones.every(({ zone }) => {
        if (!a.include_weekends && isWeekend(s, zone!)) return false;
        const from = minuteOfDay(s, zone!);
        const to = minuteOfDay(e, zone!) || 24 * 60;
        return to > from && from >= a.start_hour * 60 && to <= a.end_hour * 60;
      });
      if (!ok) continue;
      // Prefer times near the middle of everyone's day (fewer early mornings / late evenings).
      const score = zones.reduce((sum, { zone }) => sum + Math.abs(minuteOfDay(s, zone!) - 13 * 60), 0);
      slots.push({ start: s, score });
    }
    if (!slots.length) {
      return { slots: [], note: `No ${a.duration_minutes}-minute slot fits ${a.start_hour}:00–${a.end_hour}:00 for everyone. Try wider hours or include weekends.` };
    }
    const best = slots.sort((x, y) => x.score - y.score || x.start.getTime() - y.start.getTime()).slice(0, 5).sort((x, y) => x.start.getTime() - y.start.getTime());
    return {
      duration_minutes: a.duration_minutes,
      slots: best.map((b) => zones.map((z) => describe(b.start, z.zone!, z.input))),
    };
  },
});

export const TIME_TOOLS: Tool[] = [convertTime, findMeetingTime];
