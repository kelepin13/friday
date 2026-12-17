import { AgentService } from '../src/agent/agent.service';
import { CORE_TOOLS } from '../src/agent/tools/core.tools';
import { scheduleDaily } from '../src/briefing/briefing.scheduler';
import { BriefingService, briefingTemplate } from '../src/briefing/briefing.service';
import { CalendarProvider } from '../src/integrations/google/calendar';
import { GoogleAuthError } from '../src/integrations/google/google-account';
import { DayForecast, WeatherProvider } from '../src/integrations/weather';
import { LlmError } from '../src/llm/llm.types';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { FakeLlm, text } from './fake-llm';

const NOW = new Date('2026-11-03T23:00:00Z'); // Wednesday 4 Nov, 06:00 WIB
const FORECAST: DayForecast = { place: 'Tangerang Selatan', date: '2026-11-04', description: 'light showers', tempMin: 25, tempMax: 33, rainChance: 75, rainyHours: ['14:00–17:00'] };

const weather: WeatherProvider = { forecast: async () => FORECAST };
const calendarWith = (events: Awaited<ReturnType<CalendarProvider['eventsForDay']>>, connected = true): CalendarProvider => ({
  isConnected: async () => connected,
  eventsForDay: async () => events,
});

function setup(script: ConstructorParameters<typeof FakeLlm>[0], calendar: CalendarProvider | null) {
  const llm = new FakeLlm(script);
  const store = new InMemoryStore();
  const agent = new AgentService(llm, store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: CORE_TOOLS, now: () => NOW });
  return { llm, store, briefing: new BriefingService(agent, weather, calendar, 'Asia/Jakarta', () => NOW) };
}

describe('BriefingService', () => {
  it('sends weather and events to the model and keeps the result in history', async () => {
    const events = [{ title: 'Interview HENNGE', start: '09:00', end: '10:00', location: 'Zoom' }];
    const { llm, store, briefing } = setup([text('Good morning, Pin. Take an umbrella.')], calendarWith(events));

    expect(await briefing.compose('111')).toBe('Good morning, Pin. Take an umbrella.');
    const prompt = (llm.requests[0].turns[0].parts[0] as { text: string }).text;
    expect(prompt).toContain('Write my morning briefing');
    expect(prompt).toContain('"description":"light showers"');
    expect(prompt).toContain('"title":"Interview HENNGE"');
    expect(prompt).toContain('Wednesday, 4 November 2026');
    expect(llm.requests[0].tools).toEqual([]);
    expect(await store.recentMessages('111', 5)).toEqual([{ role: 'assistant', content: 'Good morning, Pin. Take an umbrella.' }]);
  });

  it('falls back to the template when the model quota is used up', async () => {
    const { briefing } = setup([new LlmError('429', 'quota')], calendarWith([]));
    const out = await briefing.compose('111');
    expect(out).toContain('Good morning, Pin.');
    expect(out).toContain('Weather in Tangerang Selatan: light showers, 25–33°C, 75% chance of rain, likely 14:00–17:00.');
    expect(out).toContain('Nothing on your Google Calendar today.');
  });

  it('reports calendar states honestly', async () => {
    expect((await setup([], null).briefing.gather()).calendar).toBe('not_configured');
    expect((await setup([], calendarWith([], false)).briefing.gather()).calendar).toBe('not_connected');
    const broken: CalendarProvider = { isConnected: async () => true, eventsForDay: async () => { throw new GoogleAuthError('revoked'); } };
    const data = await setup([], broken).briefing.gather();
    expect(data).toMatchObject({ calendar: 'error', calendarError: 'Google access is no longer valid. Send /google to reconnect.' });
  });

  it('still briefs when the weather service is down', async () => {
    const llm = new FakeLlm([]);
    const agent = new AgentService(llm, new InMemoryStore(), { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: [] });
    const down: WeatherProvider = { forecast: async () => { throw new Error('timeout'); } };
    const data = await new BriefingService(agent, down, null, 'Asia/Jakarta', () => NOW).gather();
    expect(data.weather).toBeNull();
    expect(briefingTemplate(data, 'Pin')).toContain("Weather data isn't available right now.");
  });
});

describe('briefingTemplate', () => {
  it('lists events with times and locations', () => {
    const out = briefingTemplate(
      { date: 'Wednesday 4 November 2026', weather: FORECAST, calendar: 'ok', events: [{ title: 'Interview', start: '09:00', end: '10:00', location: 'Zoom' }, { title: 'Holiday', start: 'All day' }] },
      'Pin',
    );
    expect(out).toContain('Today:\n- 09:00–10:00 Interview (Zoom)\n- All day Holiday');
  });
  it('tells you how to connect the calendar', () => {
    expect(briefingTemplate({ date: 'x', weather: null, calendar: 'not_connected', events: [] }, 'Pin')).toContain('Send /google');
  });
  it('can be written in Indonesian', () => {
    const out = briefingTemplate({ date: 'Rabu, 04 November 2026', weather: { ...FORECAST, description: 'hujan lokal ringan', rainyHours: ['14.00–17.00'] }, calendar: 'ok', events: [] }, 'Pin', 'id');
    expect(out).toContain('Selamat pagi, Pin.');
    expect(out).toContain('Cuaca Tangerang Selatan: hujan lokal ringan, 25–33°C, peluang hujan 75%, kemungkinan hujan 14.00–17.00.');
    expect(out).toContain('Tidak ada jadwal di Google Calendar hari ini.');
  });
});

describe('scheduleDaily', () => {
  it('schedules 06:00 Jakarta time, which is 23:00 UTC the day before', () => {
    const logs: string[] = [];
    const cron = scheduleDaily('06:00', 'Asia/Jakarta', async () => {}, (m) => logs.push(m));
    const next = cron.nextRun()!;
    cron.stop();
    expect(next.getUTCHours()).toBe(23);
    expect(next.getUTCMinutes()).toBe(0);
    expect(logs[0]).toMatch(/06:00 Asia\/Jakarta/);
  });
});

describe('BriefingService extras: Gmail, reminders, job follow-ups', () => {
  const mail = (ready = true) => ({
    isReady: async () => ready,
    search: async () => ({
      estimatedTotal: 3,
      messages: [
        { id: '1', from: 'HENNGE Recruiting <recruit@hennge.com>', subject: 'Interview', date: '', snippet: '', unread: true },
        { id: '2', from: 'bank@example.com', subject: 'Statement', date: '', snippet: '', unread: true },
      ],
    }),
    read: async () => {
      throw new Error('unused');
    },
  });

  async function build(ready = true) {
    const llm = new FakeLlm([new LlmError('429', 'quota')]);
    const store = new InMemoryStore();
    const agent = new AgentService(llm, store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: CORE_TOOLS, now: () => NOW });
    await store.addReminder({ chatId: '111', text: 'Pay electricity', dueAt: new Date('2026-11-04T05:00:00Z'), repeat: 'none' }); // 12:00 WIB today
    await store.addReminder({ chatId: '111', text: 'Tomorrow thing', dueAt: new Date('2026-11-05T05:00:00Z'), repeat: 'none' });
    await store.addReminder({ chatId: '222', text: 'Someone else', dueAt: new Date('2026-11-04T05:00:00Z'), repeat: 'none' });
    await store.addJob({ company: 'HENNGE', role: 'GIP', status: 'interviewing', location: null, url: null, appliedOn: null, nextAction: 'Send thank-you email', nextActionOn: '2026-11-04', notes: null });
    await store.addJob({ company: 'Later Co', role: 'Dev', status: 'applied', location: null, url: null, appliedOn: null, nextAction: 'Follow up', nextActionOn: '2026-11-20', notes: null });
    const briefing = new BriefingService(agent, weather, calendarWith([]), 'Asia/Jakarta', () => NOW, () => {}, 'en', { mail: mail(ready), store });
    return briefing;
  }

  it('adds unread mail, today\'s reminders for this chat, and due follow-ups', async () => {
    const data = await (await build()).gather('111');
    expect(data.emails).toEqual({ unread: 3, latest: [{ from: 'HENNGE Recruiting', subject: 'Interview' }, { from: 'bank@example.com', subject: 'Statement' }] });
    expect(data.reminders_today).toEqual([{ time: '12:00', text: 'Pay electricity' }]);
    expect(data.job_follow_ups).toEqual([{ id: '1', company: 'HENNGE', role: 'GIP', next_action: 'Send thank-you email', due: '2026-11-04' }]);
  });

  it('writes them into the template when the model is down', async () => {
    const out = await (await build()).compose('111');
    expect(out).toContain('Unread email: 3 (from HENNGE Recruiting, bank@example.com).');
    expect(out).toContain('Reminders today:\n- 12:00 Pay electricity');
    expect(out).toContain('Job follow-ups due:\n- HENNGE (GIP): Send thank-you email [2026-11-04]');
  });

  it('leaves email out entirely when Gmail is not granted', async () => {
    const data = await (await build(false)).gather('111');
    expect(data.emails).toBeUndefined();
  });
});

describe('senderName', () => {
  it('keeps the display name, or the bare address', () => {
    const { senderName } = jest.requireActual('../src/briefing/briefing.service');
    expect(senderName('"Budi, HR" <budi@x.com>')).toBe('Budi, HR');
    expect(senderName('<noreply@x.com>')).toBe('noreply@x.com');
    expect(senderName('plain@x.com')).toBe('plain@x.com');
  });
});
