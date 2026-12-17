import { AgentService } from '../src/agent/agent.service';
import { CALENDAR_TOOLS } from '../src/agent/tools/calendar.tools';
import { CalendarProvider, GoogleCalendar, NewCalendarEvent } from '../src/integrations/google/calendar';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { call, FakeLlm, text } from './fake-llm';

const NOW = new Date('2026-12-17T01:00:00Z'); // Thu 17 Dec, 08:00 WIB

class FakeCalendar implements CalendarProvider {
  created: NewCalendarEvent[] = [];
  constructor(private readonly writable = true) {}
  async isConnected() { return true; }
  async eventsForDay() { return []; }
  async canCreate() { return this.writable; }
  async createEvent(e: NewCalendarEvent) {
    this.created.push(e);
    return { id: 'evt1', link: 'https://calendar.google.com/event?eid=1', meetLink: e.googleMeet ? 'https://meet.google.com/abc-defg-hij' : null };
  }
}

function setup(script: ConstructorParameters<typeof FakeLlm>[0], calendar: CalendarProvider) {
  const llm = new FakeLlm(script);
  const agent = new AgentService(llm, new InMemoryStore(), {
    defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: CALENDAR_TOOLS, now: () => NOW, calendar,
  });
  return { llm, agent };
}

describe('create_calendar_event', () => {
  it('asks first, then creates the event in the right zone with a Meet link', async () => {
    const cal = new FakeCalendar();
    const { agent } = setup(
      [call('create_calendar_event', { title: 'Call with Catherine (Ditto)', start: '2026-12-21T11:30', timezone: 'Sydney', duration_minutes: 45, google_meet: true })],
      cal,
    );
    const question = await agent.handle('1', { text: 'put my call with Catherine on Monday 11:30 Sydney time' });
    expect(question).toContain('Call with Catherine (Ditto)');
    expect(question).toContain('07:30–08:15'); // shown in Jakarta time
    expect(question).toContain('11:30 Sydney');
    expect(cal.created).toHaveLength(0);

    const done = await agent.handle('1', { text: 'yes' });
    expect(cal.created).toHaveLength(1);
    expect(cal.created[0]).toMatchObject({ title: 'Call with Catherine (Ditto)', timeZone: 'Australia/Sydney', googleMeet: true });
    expect(cal.created[0].start.toISOString()).toBe('2026-12-21T00:30:00.000Z');
    expect(cal.created[0].end.toISOString()).toBe('2026-12-21T01:15:00.000Z');
    expect(done).toContain('meet.google.com');
  });

  it('does nothing when the user says no', async () => {
    const cal = new FakeCalendar();
    const { agent } = setup([call('create_calendar_event', { title: 'Gym', start: '2026-12-18T18:00' })], cal);
    await agent.handle('1', { text: 'gym tomorrow 6pm in my calendar' });
    await agent.handle('1', { text: 'no' });
    expect(cal.created).toHaveLength(0);
  });

  it('explains how to grant write access when only read access was given', async () => {
    const { agent } = setup([call('create_calendar_event', { title: 'Gym', start: '2026-12-18T18:00' })], new FakeCalendar(false));
    await agent.handle('1', { text: 'gym tomorrow 6pm' });
    expect(await agent.handle('1', { text: 'yes' })).toContain('/google');
  });

  it('sends the right request to Google', async () => {
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'e1', htmlLink: 'https://cal/e1', hangoutLink: 'https://meet/x' }), { status: 200 }));
    const account = { accessToken: async () => 'TOKEN', isConnected: async () => true, hasScope: async () => true } as any;
    const cal = new GoogleCalendar(account, 'Asia/Jakarta', () => NOW, fetchMock as any);
    const res = await cal.createEvent({
      title: 'Interview', start: new Date('2026-12-21T00:30:00Z'), end: new Date('2026-12-21T01:30:00Z'), timeZone: 'Australia/Sydney',
      attendees: ['hr@example.com'], googleMeet: true,
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('conferenceDataVersion=1');
    expect(url).toContain('sendUpdates=all');
    expect(init.headers.authorization).toBe('Bearer TOKEN');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ summary: 'Interview', start: { dateTime: '2026-12-21T00:30:00.000Z', timeZone: 'Australia/Sydney' }, attendees: [{ email: 'hr@example.com' }] });
    expect(body.conferenceData.createRequest.conferenceSolutionKey.type).toBe('hangoutsMeet');
    expect(res).toEqual({ id: 'e1', link: 'https://cal/e1', meetLink: 'https://meet/x' });
  });
});
