import {
  Fact,
  StoredJob,
  JobFields,
  JobFilter,
  MemoryStore,
  Note,
  OPEN_JOB_STATUSES,
  PendingAction,
  Reminder,
  Role,
  StoredMessage,
} from './memory.store';

/** Same behaviour as PostgresStore, kept in memory. Used by the tests. */
export class InMemoryStore implements MemoryStore {
  private messages = new Map<string, StoredMessage[]>();
  private facts: Fact[] = [];
  private nextFactId = 1;
  private settings = new Map<string, string>();
  private pending = new Map<string, PendingAction>();
  private reminders: Array<Reminder & { active: boolean }> = [];
  private notes: Note[] = [];
  private jobs: StoredJob[] = [];
  private nextId = { reminder: 1, note: 1, job: 1 };
  /** Lets tests order notes and jobs deterministically. */
  clock: () => Date = () => new Date();

  async addMessage(chatId: string, role: Role, content: string) {
    const list = this.messages.get(chatId) ?? [];
    list.push({ role, content });
    this.messages.set(chatId, list);
  }
  async recentMessages(chatId: string, limit: number) {
    return (this.messages.get(chatId) ?? []).slice(-limit);
  }
  async clearMessages(chatId: string) {
    this.messages.delete(chatId);
  }
  async addFact(content: string) {
    const fact = { id: this.nextFactId++, content };
    this.facts.push(fact);
    return fact;
  }
  async listFacts() {
    return [...this.facts];
  }
  async deleteFact(id: number) {
    const before = this.facts.length;
    this.facts = this.facts.filter((f) => f.id !== id);
    return this.facts.length < before;
  }
  async getSetting(key: string) {
    return this.settings.get(key) ?? null;
  }
  async setSetting(key: string, value: string) {
    this.settings.set(key, value);
  }
  async getPending(chatId: string) {
    return this.pending.get(chatId) ?? null;
  }
  async setPending(chatId: string, action: PendingAction) {
    this.pending.set(chatId, action);
  }
  async clearPending(chatId: string) {
    this.pending.delete(chatId);
  }

  async addReminder(r: Omit<Reminder, 'id'>) {
    const saved = { ...r, id: this.nextId.reminder++, active: true };
    this.reminders.push(saved);
    return strip(saved);
  }
  async listReminders(chatId: string) {
    return this.reminders
      .filter((r) => r.active && r.chatId === chatId)
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id - b.id)
      .map(strip);
  }
  async getReminder(id: number) {
    const r = this.reminders.find((x) => x.id === id && x.active);
    return r ? strip(r) : null;
  }
  async cancelReminder(id: number) {
    const r = this.reminders.find((x) => x.id === id && x.active);
    if (r) r.active = false;
    return Boolean(r);
  }
  async claimDueReminders(now: Date, next: (r: Reminder) => Date | null) {
    const due = this.reminders.filter((r) => r.active && r.dueAt <= now).sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.id - b.id);
    const out = due.map(strip);
    for (const r of due) {
      const following = next(strip(r));
      if (following) r.dueAt = following;
      else r.active = false;
    }
    return out;
  }

  async addNote(content: string) {
    const note = { id: this.nextId.note++, content, createdAt: this.clock() };
    this.notes.push(note);
    return { ...note };
  }
  async searchNotes(query: string, limit: number) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return this.notes
      .filter((n) => words.every((w) => n.content.toLowerCase().includes(w)))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id)
      .slice(0, limit)
      .map((n) => ({ ...n }));
  }
  async getNote(id: number) {
    const n = this.notes.find((x) => x.id === id);
    return n ? { ...n } : null;
  }
  async deleteNote(id: number) {
    const before = this.notes.length;
    this.notes = this.notes.filter((n) => n.id !== id);
    return this.notes.length < before;
  }

  async addJob(fields: JobFields) {
    const job = { ...fields, id: this.nextId.job++, updatedAt: this.clock() };
    this.jobs.push(job);
    return { ...job };
  }
  async updateJob(id: number, patch: Partial<JobFields>) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return null;
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (job as unknown as Record<string, unknown>)[k] = v;
    job.updatedAt = this.clock();
    return { ...job };
  }
  async getJob(id: number) {
    const job = this.jobs.find((j) => j.id === id);
    return job ? { ...job } : null;
  }
  async listJobs(filter: JobFilter) {
    const q = filter.search?.trim().toLowerCase();
    return this.jobs
      .filter((j) => !filter.status || j.status === filter.status)
      .filter((j) => !(filter.openOnly || filter.followUpBy) || OPEN_JOB_STATUSES.includes(j.status))
      .filter((j) => !q || `${j.company} ${j.role}`.toLowerCase().includes(q))
      .filter((j) => !filter.followUpBy || (j.nextActionOn !== null && j.nextActionOn <= filter.followUpBy))
      .sort((a, b) =>
        filter.followUpBy && a.nextActionOn !== b.nextActionOn
          ? (a.nextActionOn ?? '').localeCompare(b.nextActionOn ?? '')
          : b.updatedAt.getTime() - a.updatedAt.getTime() || Number(b.id) - Number(a.id),
      )
      .map((j) => ({ ...j }));
  }
  async deleteJob(id: number) {
    const before = this.jobs.length;
    this.jobs = this.jobs.filter((j) => j.id !== id);
    return this.jobs.length < before;
  }
}

function strip({ id, chatId, text, dueAt, repeat }: Reminder & { active?: boolean }): Reminder {
  return { id, chatId, text, dueAt: new Date(dueAt), repeat };
}
