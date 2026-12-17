import { JobApplication, JobFields, JobFilter, JobId, MemoryStore } from '../memory/memory.store';

/**
 * Where job applications live. Friday's own Postgres table by default, or the Job Hunt app's API
 * (JOBHUNT_API_URL) so Telegram and the mobile app share one list.
 */
export interface JobStore {
  readonly kind: 'local' | 'jobhunt';
  addJob(fields: JobFields): Promise<JobApplication>;
  updateJob(id: JobId, patch: Partial<JobFields>): Promise<JobApplication | null>;
  getJob(id: JobId): Promise<JobApplication | null>;
  /** Most recently updated first. */
  listJobs(filter: JobFilter): Promise<JobApplication[]>;
  deleteJob(id: JobId): Promise<boolean>;
}

/** Friday's own table (ids are integers). */
export function localJobStore(store: MemoryStore): JobStore {
  const num = (id: JobId) => {
    const n = typeof id === 'number' ? id : Number(String(id).replace(/^#/, ''));
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  return {
    kind: 'local',
    addJob: (fields) => store.addJob(fields),
    updateJob: async (id, patch) => (num(id) ? store.updateJob(num(id)!, patch) : null),
    getJob: async (id) => (num(id) ? store.getJob(num(id)!) : null),
    listJobs: (filter) => store.listJobs(filter),
    deleteJob: async (id) => (num(id) ? store.deleteJob(num(id)!) : false),
  };
}
