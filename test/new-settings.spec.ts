import { AgentService } from '../src/agent/agent.service';
import { BriefingService, briefingTemplate } from '../src/briefing/briefing.service';
import { validateEnv } from '../src/config/env';
import { EmailSummary, MailProvider } from '../src/integrations/google/gmail';
import { WeatherProvider } from '../src/integrations/weather';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { FakeLlm } from './fake-llm';

const base = { TELEGRAM_BOT_TOKEN: 't', GEMINI_API_KEY: 'k', DATABASE_URL: 'postgresql://x' };

describe('new settings', () => {
  it('has defaults for calendar writing and the weekly report', () => {
    expect(validateEnv(base)).toMatchObject({ CALENDAR_WRITE: 'on', WEEKLY_REPORT: 'on', WEEKLY_REPORT_DAY: 'sun', WEEKLY_REPORT_TIME: '19:00', JOBHUNT_API_URL: '' });
  });
  it('needs login details and a valid URL for the Job Hunt API', () => {
    expect(() => validateEnv({ ...base, JOBHUNT_API_URL: 'localhost:3000' })).toThrow(/JOBHUNT_API_URL must start with http[\s\S]*JOBHUNT_EMAIL/);
    expect(validateEnv({ ...base, JOBHUNT_API_URL: 'http://host.docker.internal:3000/api', JOBHUNT_EMAIL: 'a@b.c', JOBHUNT_PASSWORD: 'p' }).JOBHUNT_API_URL).toContain('3000');
  });
  it('rejects a bad weekly time', () => {
    expect(() => validateEnv({ ...base, WEEKLY_REPORT_TIME: '7pm' })).toThrow(/WEEKLY_REPORT_TIME/);
  });
});

describe('briefing job emails', () => {
  it('adds matched job emails with a suggested update', async () => {
    const store = new InMemoryStore();
    await store.addJob({ company: 'Nordwave', role: 'Backend Developer', status: 'applied', location: null, url: null, appliedOn: null, nextAction: null, nextActionOn: null, notes: null });
    const msg: EmailSummary = { id: '1', from: 'Nordwave Talent <talent@nordwave.com>', subject: 'Interview invitation', date: '', snippet: 'Please share your availability', unread: true };
    const mail: MailProvider = { isReady: async () => true, search: async () => ({ messages: [msg], estimatedTotal: 1 }), read: async () => { throw new Error('unused'); } };
    const weather: WeatherProvider = { forecast: async () => { throw new Error('offline'); } } as any;
    const agent = new AgentService(new FakeLlm([]), store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: [] });
    const data = await new BriefingService(agent, weather, null, 'Asia/Jakarta', () => new Date('2026-12-17T00:00:00Z'), () => {}, 'en', { mail, store }).gather('1');
    expect(data.job_emails).toEqual([{ kind: 'interview', subject: 'Interview invitation', from: 'Nordwave Talent', suggested_status: 'interviewing', company: 'Nordwave', role: 'Backend Developer' }]);
    expect(briefingTemplate(data, 'Pin')).toContain('Nordwave: interview invite → interviewing?');
  });
});
