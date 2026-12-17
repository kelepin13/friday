import { AgentService } from '../src/agent/agent.service';
import { JOB_TOOLS } from '../src/agent/tools/jobs.tools';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { JobFields } from '../src/memory/memory.store';
import { call, FakeLlm, text } from './fake-llm';

const NOW = new Date('2026-11-06T02:20:00Z'); // 6 Nov, 09:20 WIB

function setup(script: ConstructorParameters<typeof FakeLlm>[0]) {
  const llm = new FakeLlm(script);
  const store = new InMemoryStore();
  const agent = new AgentService(llm, store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: JOB_TOOLS, now: () => NOW });
  const lastResult = (i: number) => {
    const part = llm.requests[i].turns.at(-1)!.parts[0];
    if (part.type !== 'tool_result') throw new Error('expected a tool result');
    return part.result as Record<string, any>;
  };
  return { llm, store, agent, lastResult };
}

const job = (over: Partial<JobFields>): JobFields => ({
  company: 'Acme', role: 'Engineer', status: 'applied', location: null, url: null, appliedOn: null, nextAction: null, nextActionOn: null, notes: null, ...over,
});

describe('job application tools', () => {
  it('adds an application dated today unless it is only on the wishlist', async () => {
    const { store, agent, lastResult } = setup([
      call('add_job_application', { company: 'HENNGE', role: 'Global Internship Program', location: 'Tokyo' }),
      text('Tracking it.'),
      call('add_job_application', { company: 'Appier', role: 'Backend Engineer', status: 'wishlist' }),
      text('Added to your wishlist.'),
    ]);
    await agent.handle('111', { text: 'I applied to HENNGE GIP' });
    expect(lastResult(1).application).toMatchObject({ id: 1, status: 'applied', applied_on: '2026-11-06', location: 'Tokyo' });
    await agent.handle('111', { text: 'I want to apply to Appier' });
    expect(lastResult(3).application).toMatchObject({ status: 'wishlist', applied_on: null });
    expect((await store.listJobs({ openOnly: true })).map((j) => j.company).sort()).toEqual(['Appier', 'HENNGE']);
  });

  it('updates only the fields that change', async () => {
    const { store, agent, lastResult } = setup([
      call('update_job_application', { id: 1, status: 'interviewing', next_action: 'Coding test', next_action_on: '2026-11-10' }),
      text('Good luck.'),
      call('update_job_application', { id: 7, status: 'offer' }),
      text('?'),
    ]);
    await store.addJob(job({ company: 'HENNGE', location: 'Tokyo' }));
    await agent.handle('111', { text: 'HENNGE sent a coding test for the 10th' });
    expect(lastResult(1).application).toMatchObject({ status: 'interviewing', next_action: 'Coding test', next_action_on: '2026-11-10', location: 'Tokyo' });
    await agent.handle('111', { text: 'offer from #7' });
    expect(lastResult(3)).toEqual({ error: 'No application #7' });
  });

  it('rejects malformed dates before touching the store', async () => {
    const { store, agent, lastResult } = setup([call('update_job_application', { id: 1, next_action_on: 'next Tuesday' }), text('?')]);
    await store.addJob(job({}));
    await agent.handle('111', { text: 'x' });
    expect(lastResult(1).error).toMatch(/YYYY-MM-DD/);
    expect((await store.getJob(1))?.nextActionOn).toBeNull();
  });

  it('lists open applications by default and closed ones on request', async () => {
    const { store, agent, lastResult } = setup([call('list_job_applications'), text('.'), call('list_job_applications', { include_closed: true }), text('.')]);
    await store.addJob(job({ company: 'A', status: 'rejected' }));
    await store.addJob(job({ company: 'B', status: 'interviewing' }));
    await agent.handle('111', { text: 'my applications?' });
    expect(lastResult(1).applications.map((a: { company: string }) => a.company)).toEqual(['B']);
    await agent.handle('111', { text: 'including rejected' });
    expect(lastResult(3).applications).toHaveLength(2);
  });

  it('asks before deleting an application', async () => {
    const { store, agent } = setup([call('delete_job_application', { id: 1 })]);
    await store.addJob(job({ company: 'HENNGE', role: 'GIP' }));
    expect(await agent.handle('111', { text: 'remove HENNGE' })).toMatch(/^Delete application #1: GIP at HENNGE\. Shall I go ahead/);
    expect(await agent.handle('111', { text: 'no' })).toBe('Very well, Pin. Cancelled.');
    expect(await store.getJob(1)).not.toBeNull();
  });

  it('finds open follow-ups due by a date, soonest first', async () => {
    const store = new InMemoryStore();
    await store.addJob(job({ company: 'Later', nextActionOn: '2026-11-20' }));
    await store.addJob(job({ company: 'Due', nextActionOn: '2026-11-06' }));
    await store.addJob(job({ company: 'Overdue', nextActionOn: '2026-11-01' }));
    await store.addJob(job({ company: 'Closed', status: 'rejected', nextActionOn: '2026-11-01' }));
    expect((await store.listJobs({ followUpBy: '2026-11-06' })).map((j) => j.company)).toEqual(['Overdue', 'Due']);
  });
});
