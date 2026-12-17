import { Pool } from 'pg';
import {
  Fact,
  JobApplication,
  StoredJob,
  JobFields,
  JobFilter,
  MemoryStore,
  Note,
  OPEN_JOB_STATUSES,
  PendingAction,
  Reminder,
  Repeat,
  Role,
  StoredMessage,
} from './memory.store';

const REMINDER_COLS = 'id, chat_id, text, due_at, repeat';
const JOB_COLS = `id, company, role, status, location, url, to_char(applied_on, 'YYYY-MM-DD') AS applied_on, next_action,
  to_char(next_action_on, 'YYYY-MM-DD') AS next_action_on, notes, updated_at`;
/** camelCase field -> column, for partial updates. */
const JOB_COLUMNS: Record<keyof JobFields, string> = {
  company: 'company', role: 'role', status: 'status', location: 'location', url: 'url', appliedOn: 'applied_on',
  nextAction: 'next_action', nextActionOn: 'next_action_on', notes: 'notes',
};

interface ReminderRow { id: number; chat_id: string; text: string; due_at: Date; repeat: Repeat }
const toReminder = (r: ReminderRow): Reminder => ({ id: r.id, chatId: r.chat_id, text: r.text, dueAt: r.due_at, repeat: r.repeat });

interface JobRow {
  id: number; company: string; role: string; status: JobApplication['status']; location: string | null; url: string | null;
  applied_on: string | null; next_action: string | null; next_action_on: string | null; notes: string | null; updated_at: Date;
}
const toJob = (r: JobRow): StoredJob => ({
  id: r.id, company: r.company, role: r.role, status: r.status, location: r.location, url: r.url, appliedOn: r.applied_on,
  nextAction: r.next_action, nextActionOn: r.next_action_on, notes: r.notes, updatedAt: r.updated_at,
});

export class PostgresStore implements MemoryStore {
  constructor(private readonly pool: Pool) {}

  async addMessage(chatId: string, role: Role, content: string): Promise<void> {
    await this.pool.query('INSERT INTO messages (chat_id, role, content) VALUES ($1, $2, $3)', [chatId, role, content]);
  }

  async recentMessages(chatId: string, limit: number): Promise<StoredMessage[]> {
    const { rows } = await this.pool.query<StoredMessage>(
      `SELECT role, content FROM (
         SELECT role, content, created_at, id FROM messages
         WHERE chat_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2
       ) recent ORDER BY created_at ASC, id ASC`,
      [chatId, limit],
    );
    return rows;
  }

  async clearMessages(chatId: string): Promise<void> {
    await this.pool.query('DELETE FROM messages WHERE chat_id = $1', [chatId]);
  }

  async addFact(content: string): Promise<Fact> {
    const { rows } = await this.pool.query<Fact>('INSERT INTO facts (content) VALUES ($1) RETURNING id, content', [content]);
    return rows[0];
  }

  async listFacts(): Promise<Fact[]> {
    const { rows } = await this.pool.query<Fact>('SELECT id, content FROM facts ORDER BY id');
    return rows;
  }

  async deleteFact(id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query('DELETE FROM facts WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async getSetting(key: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ value: string }>('SELECT value FROM settings WHERE key = $1', [key]);
    return rows[0]?.value ?? null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.pool.query(
      'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
      [key, value],
    );
  }

  async getPending(chatId: string): Promise<PendingAction | null> {
    const { rows } = await this.pool.query<PendingAction>('SELECT tool, args FROM pending_actions WHERE chat_id = $1', [chatId]);
    return rows[0] ?? null;
  }

  async setPending(chatId: string, action: PendingAction): Promise<void> {
    await this.pool.query(
      `INSERT INTO pending_actions (chat_id, tool, args) VALUES ($1, $2, $3)
       ON CONFLICT (chat_id) DO UPDATE SET tool = EXCLUDED.tool, args = EXCLUDED.args, created_at = now()`,
      [chatId, action.tool, JSON.stringify(action.args)],
    );
  }

  async clearPending(chatId: string): Promise<void> {
    await this.pool.query('DELETE FROM pending_actions WHERE chat_id = $1', [chatId]);
  }

  async addReminder(r: Omit<Reminder, 'id'>): Promise<Reminder> {
    const { rows } = await this.pool.query<ReminderRow>(
      `INSERT INTO reminders (chat_id, text, due_at, repeat) VALUES ($1, $2, $3, $4) RETURNING ${REMINDER_COLS}`,
      [r.chatId, r.text, r.dueAt, r.repeat],
    );
    return toReminder(rows[0]);
  }

  async listReminders(chatId: string): Promise<Reminder[]> {
    const { rows } = await this.pool.query<ReminderRow>(
      `SELECT ${REMINDER_COLS} FROM reminders WHERE chat_id = $1 AND active ORDER BY due_at, id`,
      [chatId],
    );
    return rows.map(toReminder);
  }

  async getReminder(id: number): Promise<Reminder | null> {
    const { rows } = await this.pool.query<ReminderRow>(`SELECT ${REMINDER_COLS} FROM reminders WHERE id = $1 AND active`, [id]);
    return rows[0] ? toReminder(rows[0]) : null;
  }

  async cancelReminder(id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query('UPDATE reminders SET active = false WHERE id = $1 AND active', [id]);
    return (rowCount ?? 0) > 0;
  }

  async claimDueReminders(now: Date, next: (r: Reminder) => Date | null): Promise<Reminder[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<ReminderRow>(
        `SELECT ${REMINDER_COLS} FROM reminders WHERE active AND due_at <= $1 ORDER BY due_at, id FOR UPDATE SKIP LOCKED`,
        [now],
      );
      const due = rows.map(toReminder);
      for (const r of due) {
        const following = next(r);
        await client.query(
          following
            ? 'UPDATE reminders SET due_at = $2, last_sent_at = now() WHERE id = $1'
            : 'UPDATE reminders SET active = false, last_sent_at = now() WHERE id = $1',
          following ? [r.id, following] : [r.id],
        );
      }
      await client.query('COMMIT');
      return due;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async addNote(content: string): Promise<Note> {
    const { rows } = await this.pool.query<{ id: number; content: string; created_at: Date }>(
      'INSERT INTO notes (content) VALUES ($1) RETURNING id, content, created_at',
      [content],
    );
    return { id: rows[0].id, content: rows[0].content, createdAt: rows[0].created_at };
  }

  async searchNotes(query: string, limit: number): Promise<Note[]> {
    const words = query.trim().split(/\s+/).filter(Boolean);
    // Every word must appear somewhere in the note.
    const where = words.map((_, i) => `content ILIKE $${i + 2}`).join(' AND ');
    const { rows } = await this.pool.query<{ id: number; content: string; created_at: Date }>(
      `SELECT id, content, created_at FROM notes ${where ? `WHERE ${where}` : ''} ORDER BY created_at DESC, id DESC LIMIT $1`,
      [limit, ...words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`)],
    );
    return rows.map((r) => ({ id: r.id, content: r.content, createdAt: r.created_at }));
  }

  async getNote(id: number): Promise<Note | null> {
    const { rows } = await this.pool.query<{ id: number; content: string; created_at: Date }>(
      'SELECT id, content, created_at FROM notes WHERE id = $1',
      [id],
    );
    return rows[0] ? { id: rows[0].id, content: rows[0].content, createdAt: rows[0].created_at } : null;
  }

  async deleteNote(id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query('DELETE FROM notes WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }

  async addJob(f: JobFields): Promise<StoredJob> {
    const { rows } = await this.pool.query<JobRow>(
      `INSERT INTO job_applications (company, role, status, location, url, applied_on, next_action, next_action_on, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${JOB_COLS}`,
      [f.company, f.role, f.status, f.location, f.url, f.appliedOn, f.nextAction, f.nextActionOn, f.notes],
    );
    return toJob(rows[0]);
  }

  async updateJob(id: number, patch: Partial<JobFields>): Promise<StoredJob | null> {
    const entries = (Object.keys(patch) as Array<keyof JobFields>).filter((k) => patch[k] !== undefined);
    if (entries.length === 0) return this.getJob(id);
    const sets = entries.map((k, i) => `${JOB_COLUMNS[k]} = $${i + 2}`).join(', ');
    const { rows } = await this.pool.query<JobRow>(
      `UPDATE job_applications SET ${sets}, updated_at = now() WHERE id = $1 RETURNING ${JOB_COLS}`,
      [id, ...entries.map((k) => patch[k])],
    );
    return rows[0] ? toJob(rows[0]) : null;
  }

  async getJob(id: number): Promise<StoredJob | null> {
    const { rows } = await this.pool.query<JobRow>(`SELECT ${JOB_COLS} FROM job_applications WHERE id = $1`, [id]);
    return rows[0] ? toJob(rows[0]) : null;
  }

  async listJobs(filter: JobFilter): Promise<StoredJob[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (filter.status) add('status = ?', filter.status);
    if (filter.openOnly || filter.followUpBy) add('status = ANY(?)', OPEN_JOB_STATUSES);
    if (filter.search) add("(company || ' ' || role) ILIKE ?", `%${filter.search.trim()}%`);
    if (filter.followUpBy) add('next_action_on <= ?', filter.followUpBy);
    const { rows } = await this.pool.query<JobRow>(
      `SELECT ${JOB_COLS} FROM job_applications ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY ${filter.followUpBy ? 'next_action_on, ' : ''}updated_at DESC, id DESC`,
      params,
    );
    return rows.map(toJob);
  }

  async deleteJob(id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query('DELETE FROM job_applications WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
}
