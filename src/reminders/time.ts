import { utcOffset } from '../integrations/google/calendar';
import { Repeat } from '../memory/memory.store';

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/;

/** "2026-11-06T15:30" in `timeZone` -> the UTC instant. Null when the text is not a valid local date-time. */
export function fromLocal(text: string, timeZone: string): Date | null {
  const m = LOCAL.exec(text.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  // Offset of that wall-clock time (two passes get DST edges right).
  const guess = new Date(`${y}-${mo}-${d}T${h}:${mi}:00Z`);
  if (Number.isNaN(guess.getTime()) || guess.getUTCDate() !== Number(d)) return null;
  let instant = new Date(`${y}-${mo}-${d}T${h}:${mi}:00${utcOffset(guess, timeZone)}`);
  instant = new Date(`${y}-${mo}-${d}T${h}:${mi}:00${utcOffset(instant, timeZone)}`);
  return instant;
}

/** The instant -> "2026-11-06T15:30" wall-clock time in `timeZone`. */
export function toLocal(date: Date, timeZone: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Day of week (0 = Sunday) of a wall-clock date. */
function weekday(local: string): number {
  return new Date(`${local.slice(0, 10)}T12:00:00Z`).getUTCDay();
}

function addDays(local: string, days: number): string {
  const d = new Date(`${local.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.toISOString().slice(0, 10)}T${local.slice(11, 16)}`;
}

/**
 * The next time a repeating reminder is due, strictly after `now`, at the same wall-clock time.
 * Null for one-off reminders. Skips occurrences missed while Friday was off (one message, not ten).
 */
export function nextDue(dueAt: Date, repeat: Repeat, now: Date, timeZone: string): Date | null {
  if (repeat === 'none') return null;
  let local = toLocal(dueAt, timeZone);
  for (let i = 0; i < 800; i++) {
    local = addDays(local, repeat === 'weekly' ? 7 : 1);
    if (repeat === 'weekdays' && [0, 6].includes(weekday(local))) continue;
    const at = fromLocal(local, timeZone);
    if (at && at > now) return at;
  }
  return null;
}

/** "Fri 6 Nov, 15:30" in the user's language. */
export function describeWhen(date: Date, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(date);
}
