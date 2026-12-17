import { join } from 'node:path';
import { Pool } from 'pg';
import { migrate } from '../src/memory/migrate';
import { PostgresStore } from '../src/memory/postgres.store';

// Runs against a real Postgres when TEST_DATABASE_URL is set (CI sets it); skipped otherwise.
const url = process.env.TEST_DATABASE_URL;
const maybe = url ? describe : describe.skip;

maybe('PostgresStore (real database)', () => {
  let pool: Pool;
  let store: PostgresStore;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool, join(__dirname, '..', 'migrations'));
    store = new PostgresStore(pool);
  });
  afterAll(() => pool.end());

  it('migrations are idempotent', async () => {
    expect(await migrate(pool, join(__dirname, '..', 'migrations'))).toEqual([]);
  });

  it('returns the latest N messages oldest first, per chat', async () => {
    for (const n of [1, 2, 3, 4]) await store.addMessage('a', n % 2 ? 'user' : 'assistant', `m${n}`);
    await store.addMessage('b', 'user', 'other chat');
    expect(await store.recentMessages('a', 3)).toEqual([
      { role: 'assistant', content: 'm2' },
      { role: 'user', content: 'm3' },
      { role: 'assistant', content: 'm4' },
    ]);
    await store.clearMessages('a');
    expect(await store.recentMessages('a', 10)).toEqual([]);
    expect(await store.recentMessages('b', 10)).toHaveLength(1);
  });

  it('stores, lists and deletes facts', async () => {
    const f = await store.addFact('Suka kopi');
    expect(await store.listFacts()).toEqual([{ id: f.id, content: 'Suka kopi' }]);
    expect(await store.deleteFact(f.id)).toBe(true);
    expect(await store.deleteFact(f.id)).toBe(false);
  });

  it('upserts settings', async () => {
    expect(await store.getSetting('assistant_name')).toBeNull();
    await store.setSetting('assistant_name', 'Friday');
    await store.setSetting('assistant_name', 'Edith');
    expect(await store.getSetting('assistant_name')).toBe('Edith');
  });

  it('keeps one pending action per chat with JSON args', async () => {
    await store.setPending('a', { tool: 'forget_fact', args: { id: 1 } });
    await store.setPending('a', { tool: 'forget_fact', args: { id: 2 } });
    expect(await store.getPending('a')).toEqual({ tool: 'forget_fact', args: { id: 2 } });
    await store.clearPending('a');
    expect(await store.getPending('a')).toBeNull();
  });

  it('rejects an invalid role', async () => {
    await expect(pool.query("INSERT INTO messages (chat_id, role, content) VALUES ('a', 'system', 'x')")).rejects.toThrow(/check constraint/);
  });
});

maybe('PostgresStore: reminders, notes, job applications (real database)', () => {
  let pool: Pool;
  let store: PostgresStore;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool, join(__dirname, '..', 'migrations'));
    store = new PostgresStore(pool);
  });
  afterAll(() => pool.end());

  it('claims due reminders once, even with two instances at the same time', async () => {
    const now = new Date('2026-11-06T02:00:00Z');
    await store.addReminder({ chatId: 'a', text: 'one-off', dueAt: new Date(now.getTime() - 1000), repeat: 'none' });
    const daily = await store.addReminder({ chatId: 'a', text: 'daily', dueAt: new Date(now.getTime() - 1000), repeat: 'daily' });
    await store.addReminder({ chatId: 'a', text: 'future', dueAt: new Date(now.getTime() + 60_000), repeat: 'none' });
    const tomorrow = (r: { repeat: string; dueAt: Date }) => (r.repeat === 'none' ? null : new Date(r.dueAt.getTime() + 86_400_000));

    const [x, y] = await Promise.all([store.claimDueReminders(now, tomorrow), store.claimDueReminders(now, tomorrow)]);
    expect([...x, ...y].map((r) => r.text).sort()).toEqual(['daily', 'one-off']);
    expect((await store.listReminders('a')).map((r) => r.text)).toEqual(['future', 'daily']);
    expect((await store.getReminder(daily.id))!.dueAt.getTime()).toBe(now.getTime() - 1000 + 86_400_000);
    expect(await store.cancelReminder(daily.id)).toBe(true);
    expect(await store.cancelReminder(daily.id)).toBe(false);
    expect(await store.getReminder(daily.id)).toBeNull();
  });

  it('finds notes by every word, case-insensitively, and treats % and _ literally', async () => {
    await store.addNote('Taiwan Gold Card: degree + 2 years');
    await store.addNote('100% sure about the_visa');
    await store.addNote('Japan visa notes');
    expect((await store.searchNotes('gold DEGREE', 10)).map((n) => n.content)).toEqual(['Taiwan Gold Card: degree + 2 years']);
    expect((await store.searchNotes('100%', 10))).toHaveLength(1);
    expect((await store.searchNotes('the_v', 10))).toHaveLength(1);
    expect((await store.searchNotes('', 2)).map((n) => n.content)).toEqual(['Japan visa notes', '100% sure about the_visa']);
    const id = (await store.searchNotes('japan', 1))[0].id;
    expect(await store.deleteNote(id)).toBe(true);
    expect(await store.getNote(id)).toBeNull();
  });

  it('stores job applications with plain dates and filters them', async () => {
    const base = { location: null, url: null, appliedOn: '2026-11-01', nextAction: null, nextActionOn: null, notes: null } as const;
    const a = await store.addJob({ ...base, company: 'HENNGE', role: 'GIP', status: 'applied' });
    await store.addJob({ ...base, company: 'Closed Co', role: 'Dev', status: 'rejected', nextActionOn: '2026-11-01' });
    expect(a).toMatchObject({ company: 'HENNGE', appliedOn: '2026-11-01', nextActionOn: null });

    const updated = await store.updateJob(a.id, { status: 'interviewing', nextAction: 'Coding test', nextActionOn: '2026-11-06', notes: undefined });
    expect(updated).toMatchObject({ status: 'interviewing', nextActionOn: '2026-11-06', appliedOn: '2026-11-01', notes: null });
    expect(await store.updateJob(999, { status: 'offer' })).toBeNull();

    expect((await store.listJobs({ openOnly: true })).map((j) => j.company)).toEqual(['HENNGE']);
    expect((await store.listJobs({ search: 'hen' })).map((j) => j.company)).toEqual(['HENNGE']);
    expect((await store.listJobs({ followUpBy: '2026-11-06' })).map((j) => j.company)).toEqual(['HENNGE']);
    expect((await store.listJobs({ followUpBy: '2026-11-05' }))).toEqual([]);
    expect(await store.listJobs({})).toHaveLength(2);
    await expect(store.addJob({ ...base, company: 'x', role: 'y', status: 'bogus' as never })).rejects.toThrow();
    expect(await store.deleteJob(a.id)).toBe(true);
  });
});
