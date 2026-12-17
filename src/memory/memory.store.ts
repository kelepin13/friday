export type Role = 'user' | 'assistant';

export interface StoredMessage {
  role: Role;
  content: string;
}

export interface Fact {
  id: number;
  content: string;
}

export interface PendingAction {
  tool: string;
  args: Record<string, unknown>;
}

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';

export interface Reminder {
  id: number;
  chatId: string;
  text: string;
  dueAt: Date;
  repeat: Repeat;
}

export interface Note {
  id: number;
  content: string;
  createdAt: Date;
}

export const JOB_STATUSES = ['wishlist', 'applied', 'screening', 'interviewing', 'offer', 'rejected', 'ghosted', 'withdrawn'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
/** Statuses where the application is still going somewhere. */
export const OPEN_JOB_STATUSES: JobStatus[] = ['wishlist', 'applied', 'screening', 'interviewing', 'offer'];

export interface JobFields {
  company: string;
  role: string;
  status: JobStatus;
  location: string | null;
  url: string | null;
  /** YYYY-MM-DD */
  appliedOn: string | null;
  nextAction: string | null;
  /** YYYY-MM-DD */
  nextActionOn: string | null;
  notes: string | null;
}

/** Number for Friday's own table, a UUID string when jobs live in the Job Hunt API. */
export type JobId = number | string;

export interface JobApplication extends JobFields {
  id: JobId;
  updatedAt: Date;
}

/** An application in Friday's own table (integer id). */
export interface StoredJob extends JobApplication {
  id: number;
}

export interface JobFilter {
  status?: JobStatus;
  /** Only wishlist/applied/screening/interviewing/offer. */
  openOnly?: boolean;
  /** Matches company or role, case-insensitive. */
  search?: string;
  /** Open applications whose next action is due on or before this date (YYYY-MM-DD). */
  followUpBy?: string;
}

/** Everything Friday persists. Postgres in production, in-memory in tests. */
export interface MemoryStore {
  addMessage(chatId: string, role: Role, content: string): Promise<void>;
  /** Most recent `limit` messages, oldest first. */
  recentMessages(chatId: string, limit: number): Promise<StoredMessage[]>;
  clearMessages(chatId: string): Promise<void>;

  addFact(content: string): Promise<Fact>;
  listFacts(): Promise<Fact[]>;
  deleteFact(id: number): Promise<boolean>;

  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;

  getPending(chatId: string): Promise<PendingAction | null>;
  setPending(chatId: string, action: PendingAction): Promise<void>;
  clearPending(chatId: string): Promise<void>;

  addReminder(reminder: Omit<Reminder, 'id'>): Promise<Reminder>;
  /** Active reminders, soonest first. */
  listReminders(chatId: string): Promise<Reminder[]>;
  getReminder(id: number): Promise<Reminder | null>;
  cancelReminder(id: number): Promise<boolean>;
  /**
   * Atomically takes every active reminder due at or before `now`. For each one, `next` gives the
   * following due time (repeating reminders) or null (one-off: deactivated). Safe with two instances.
   */
  claimDueReminders(now: Date, next: (r: Reminder) => Date | null): Promise<Reminder[]>;

  addNote(content: string): Promise<Note>;
  /** Newest first. An empty query returns the latest notes. */
  searchNotes(query: string, limit: number): Promise<Note[]>;
  getNote(id: number): Promise<Note | null>;
  deleteNote(id: number): Promise<boolean>;

  addJob(fields: JobFields): Promise<StoredJob>;
  updateJob(id: number, patch: Partial<JobFields>): Promise<StoredJob | null>;
  getJob(id: number): Promise<StoredJob | null>;
  /** Most recently updated first. */
  listJobs(filter: JobFilter): Promise<StoredJob[]>;
  deleteJob(id: number): Promise<boolean>;
}

export const MEMORY_STORE = Symbol('MEMORY_STORE');
