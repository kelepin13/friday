import { convertTime, findMeetingTime, resolveZone } from '../src/agent/tools/time.tools';
import { ToolContext } from '../src/agent/tools/tool';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { messagesFor } from '../src/i18n/messages';

const NOW = new Date('2026-12-17T01:00:00Z'); // Thu 17 Dec, 08:00 WIB
const ctx = { chatId: '1', store: new InMemoryStore(), timezone: 'Asia/Jakarta', now: () => NOW, messages: messagesFor('en') } as ToolContext;

describe('time zone tools', () => {
  it('resolves cities, countries and IANA names', () => {
    expect(resolveZone('Sydney')).toBe('Australia/Sydney');
    expect(resolveZone('  poland ')).toBe('Europe/Warsaw');
    expect(resolveZone('Europe/Lisbon')).toBe('Europe/Lisbon');
    expect(resolveZone('Atlantis')).toBeNull();
    expect(resolveZone('', 'Asia/Jakarta')).toBe('Asia/Jakarta');
  });

  it('converts Sydney summer time to Jakarta (the Catherine call)', async () => {
    const r = (await convertTime.run({ time: '11:30', date: '2026-12-21', from_zone: 'Sydney' }, ctx)) as any;
    expect(r.from).toMatchObject({ zone: 'Australia/Sydney', time: '11:30', weekday: 'Monday', utc_offset: 'UTC+11' });
    expect(r.to[0]).toMatchObject({ zone: 'Asia/Jakarta', date: '2026-12-21', time: '07:30', utc_offset: 'UTC+7' });
  });

  it('converts from the user zone to several zones and crosses midnight', async () => {
    const r = (await convertTime.run({ time: '23:00', date: '2026-12-17', to_zones: ['Amsterdam', 'Tokyo'] }, ctx)) as any;
    expect(r.to.map((t: any) => `${t.date} ${t.time}`)).toEqual(['2026-12-17 17:00', '2026-12-18 01:00']);
  });

  it('handles daylight saving in Europe', async () => {
    const r = (await convertTime.run({ time: '09:00', date: '2026-07-01', from_zone: 'Amsterdam' }, ctx)) as any;
    expect(r.to[0].time).toBe('14:00'); // CEST is UTC+2 in July
  });

  it('rejects unknown zones', async () => {
    expect(await convertTime.run({ time: '10:00', from_zone: 'Gotham' }, ctx)).toMatchObject({ error: expect.stringContaining('Gotham') });
  });

  it('finds slots inside working hours for everyone', async () => {
    const args = findMeetingTime.args.parse({ zones: ['Sydney', 'Amsterdam'], date: '2026-12-21', days: 2 });
    const r = (await findMeetingTime.run(args, ctx)) as any;
    expect(r.slots.length).toBeGreaterThan(0);
    for (const slot of r.slots) {
      for (const p of slot) {
        const minutes = Number(p.time.slice(0, 2)) * 60 + Number(p.time.slice(3));
        expect(minutes).toBeGreaterThanOrEqual(8 * 60);
        expect(minutes + 30).toBeLessThanOrEqual(20 * 60);
        expect(['Saturday', 'Sunday']).not.toContain(p.weekday);
      }
    }
    expect(r.slots[0][0].place).toBe('you');
  });

  it('says so when nothing fits', async () => {
    const args = findMeetingTime.args.parse({ zones: ['Los Angeles'], date: '2026-12-21', days: 1, start_hour: 9, end_hour: 17 });
    expect(await findMeetingTime.run(args, ctx)).toMatchObject({ slots: [], note: expect.any(String) });
  });
});
