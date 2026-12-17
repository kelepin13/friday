import { JobApplication, JobFields, JobFilter, JobId, JobStatus, OPEN_JOB_STATUSES } from '../memory/memory.store';
import { JobStore } from './job-store';

export interface JobHuntOptions {
  /** e.g. http://localhost:3000/api (or http://host.docker.internal:3000/api from Docker) */
  baseUrl: string;
  email: string;
  password: string;
  fetchImpl?: typeof fetch;
}

/** The Job Hunt API's application, as far as Friday needs it. */
interface ApiApplication {
  id: string;
  company: string;
  role: string;
  status: string;
  location: string | null;
  country: string | null;
  url: string | null;
  appliedAt: string | null;
  followUpAt: string | null;
  nextAction?: string | null;
  notes: string | null;
  updatedAt: string;
}

// Friday says "interviewing", the Job Hunt app says "interview". Everything else has the same name.
const toApiStatus = (s: JobStatus) => (s === 'interviewing' ? 'interview' : s);
const fromApiStatus = (s: string): JobStatus => (s === 'interview' ? 'interviewing' : (s as JobStatus));

export function fromApi(a: ApiApplication): JobApplication {
  return {
    id: a.id,
    company: a.company,
    role: a.role,
    status: fromApiStatus(a.status),
    location: [a.location, a.country].filter(Boolean).join(', ') || null,
    url: a.url,
    appliedOn: a.appliedAt,
    nextAction: a.nextAction ?? null,
    nextActionOn: a.followUpAt,
    notes: a.notes,
    updatedAt: new Date(a.updatedAt),
  };
}

export function toApi(f: Partial<JobFields>): Record<string, unknown> {
  const body: Record<string, unknown> = {
    company: f.company,
    role: f.role,
    status: f.status ? toApiStatus(f.status) : undefined,
    location: f.location,
    url: f.url,
    appliedAt: f.appliedOn,
    followUpAt: f.nextActionOn,
    nextAction: f.nextAction,
    notes: f.notes,
  };
  // PATCH semantics: leave out what isn't changing.
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

/** Job applications stored in the Job Hunt backend, so the mobile app and Friday share one list. */
export class JobHuntStore implements JobStore {
  readonly kind = 'jobhunt' as const;
  private token: string | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly base: string;

  constructor(private readonly options: JobHuntOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.base = options.baseUrl.replace(/\/+$/, '');
  }

  async addJob(fields: JobFields): Promise<JobApplication> {
    return fromApi(await this.request<ApiApplication>('POST', '/applications', toApi(fields)));
  }

  async updateJob(id: JobId, patch: Partial<JobFields>): Promise<JobApplication | null> {
    const res = await this.request<ApiApplication>('PATCH', `/applications/${encodeURIComponent(String(id))}`, toApi(patch), true);
    return res ? fromApi(res) : null;
  }

  async getJob(id: JobId): Promise<JobApplication | null> {
    const res = await this.request<ApiApplication>('GET', `/applications/${encodeURIComponent(String(id))}`, undefined, true);
    return res ? fromApi(res) : null;
  }

  async listJobs(filter: JobFilter): Promise<JobApplication[]> {
    const statuses = filter.status ? [filter.status] : filter.openOnly || filter.followUpBy ? OPEN_JOB_STATUSES : [];
    const params = new URLSearchParams({ sort: filter.followUpBy ? 'followUp' : 'updated' });
    if (statuses.length) params.set('status', statuses.map(toApiStatus).join(','));
    if (filter.search?.trim()) params.set('q', filter.search.trim());
    const rows = (await this.request<ApiApplication[]>('GET', `/applications?${params}`)).map(fromApi);
    return filter.followUpBy ? rows.filter((j) => j.nextActionOn !== null && j.nextActionOn <= filter.followUpBy!) : rows;
  }

  async deleteJob(id: JobId): Promise<boolean> {
    return (await this.request('DELETE', `/applications/${encodeURIComponent(String(id))}`, undefined, true)) !== null;
  }

  /** `nullOnMissing`: 404 (and 400 for a malformed id) returns null instead of throwing. */
  private async request<T>(method: string, path: string, body?: unknown, nullOnMissing = false, retried = false): Promise<T> {
    const token = await this.login();
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 && !retried) {
      this.token = null;
      return this.request<T>(method, path, body, nullOnMissing, true);
    }
    if (nullOnMissing && (res.status === 404 || res.status === 400)) return null as T;
    if (!res.ok) throw new Error(`Job Hunt API error ${res.status}: ${await errorMessage(res)}`);
    return (res.status === 204 ? true : await res.json()) as T;
  }

  private async login(): Promise<string> {
    if (this.token) return this.token;
    const res = await this.fetchImpl(`${this.base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: this.options.email, password: this.options.password }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Job Hunt API login failed (${res.status}): ${await errorMessage(res)}`);
    this.token = ((await res.json()) as { accessToken: string }).accessToken;
    return this.token;
  }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { message?: string | string[] };
    return Array.isArray(j.message) ? j.message.join('; ') : (j.message ?? res.statusText);
  } catch {
    return res.statusText;
  }
}
