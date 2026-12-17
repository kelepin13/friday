import { AgentService } from '../src/agent/agent.service';
import { WeeklyReportService, weeklyTemplate } from '../src/briefing/weekly-report';
import { localJobStore } from '../src/jobs/job-store';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { JobFields } from '../src/memory/memory.store';
import { FakeLlm, text } from './fake-llm';

const NOW = new Date('2026-12-20T12:00:00Z'); // Sun 20 Dec, 19:00 WIB
const job = (over: Partial<JobFields>): JobFields => ({
  company: 'Acme', role: 'Engineer', status: 'applied', location: null, url: null, appliedOn: null, nextAction: null, nextActionOn: null, notes: null, ...over,
});

async function setup(script: ConstructorParameters<typeof FakeLlm>[0]) {
  const store = new InMemoryStore();
  await store.addJob(job({ company: 'Nordwave', status: 'interviewing', appliedOn: '2026-12-15', nextAction: 'Tech interview', nextActionOn: '2026-12-22' }));
  await store.addJob(job({ company: 'Vistula', status: 'applied', appliedOn: '2026-12-18' }));
  await store.addJob(job({ company: 'Rheinwerk', status: 'rejected', appliedOn: '2026-11-20' }));
  const old = await store.addJob(job({ company: 'Porto Cloud', status: 'applied', appliedOn: '2026-11-01' }));
  (store as any).jobs.find((j: any) => j.id === old.id).updatedAt = new Date('2026-11-01T00:00:00Z');
  const llm = new FakeLlm(script);
  const agent = new AgentService(llm, store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: [], now: () => NOW });
  const weekly = new WeeklyReportService(agent, () => localJobStore(store), 'Asia/Jakarta', () => NOW);
  return { llm, weekly };
}

describe('weekly job-hunt report', () => {
  it('gathers the week', async () => {
    const { weekly } = await setup([]);
    const d = await weekly.gather();
    expect(d).toMatchObject({ from: '2026-12-14', to: '2026-12-20', open: 3, interviewing: 1, offers: 0, total_tracked: 4 });
    expect(d.sent_this_week.map((j) => j.company).sort()).toEqual(['Nordwave', 'Vistula']);
    expect(d.rejected_this_week.map((j) => j.company)).toEqual(['Rheinwerk']);
    expect(d.due_next_week).toEqual([{ company: 'Nordwave', role: 'Engineer', next_action: 'Tech interview', due: '2026-12-22' }]);
    expect(d.no_news.map((j) => j.company)).toEqual(['Porto Cloud']);
  });

  it('is written by the model, with a template when the model is down', async () => {
    const ok = await setup([text('Great week, Pin!')]);
    expect(await ok.weekly.compose('1')).toBe('Great week, Pin!');
    expect(ok.llm.requests[0].turns[0].parts[0]).toMatchObject({ type: 'text', text: expect.stringContaining('"sent_this_week"') });

    const { LlmError } = await import('../src/llm/llm.types');
    const down = await setup([new LlmError('quota', 'quota')]);
    const report = await down.weekly.compose('1');
    expect(report).toContain('This week: 2 sent');
    expect(report).toContain('2026-12-22 Nordwave');
    expect(report).toContain('Porto Cloud');
  });

  it('template mentions a quiet week', () => {
    const t = weeklyTemplate({ from: 'a', to: 'b', sent_this_week: [], open: 0, interviewing: 0, offers: 0, rejected_this_week: [], total_tracked: 0, due_next_week: [], no_news: [] }, 'Pin');
    expect(t).toContain('No applications sent this week');
  });
});
