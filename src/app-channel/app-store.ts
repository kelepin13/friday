import { Pool } from 'pg';

export type NotificationKind = 'briefing' | 'reminder' | 'weekly' | 'job_email' | 'system';

export interface AppNotification {
  id: number;
  kind: NotificationKind;
  title: string;
  body: string;
  data: Record<string, string>;
  createdAt: Date;
  read: boolean;
}

export interface AppDevice {
  token: string;
  platform: string;
}

/** What the app channel persists: its notification inbox, registered phones and announced job emails. */
export interface AppStore {
  addNotification(n: Pick<AppNotification, 'kind' | 'title' | 'body' | 'data'>): Promise<AppNotification>;
  /** Newest first. */
  listNotifications(limit: number, beforeId?: number): Promise<AppNotification[]>;
  unreadCount(): Promise<number>;
  /** Marks the given ids read, or all when none are given. */
  markRead(ids?: number[]): Promise<void>;
  saveDevice(device: AppDevice): Promise<void>;
  removeDevice(token: string): Promise<void>;
  listDevices(): Promise<AppDevice[]>;
  /** Records the email as announced; true when it was new. */
  markEmailSeen(emailId: string): Promise<boolean>;
}

type Row = { id: number; kind: NotificationKind; title: string; body: string; data: Record<string, string>; created_at: Date; read_at: Date | null };
const toNotification = (r: Row): AppNotification => ({
  id: r.id, kind: r.kind, title: r.title, body: r.body, data: r.data ?? {}, createdAt: r.created_at, read: r.read_at !== null,
});

export class PostgresAppStore implements AppStore {
  constructor(private readonly pool: Pool) {}

  async addNotification(n: Pick<AppNotification, 'kind' | 'title' | 'body' | 'data'>) {
    const { rows } = await this.pool.query<Row>(
      'INSERT INTO app_notifications (kind, title, body, data) VALUES ($1, $2, $3, $4) RETURNING *',
      [n.kind, n.title, n.body, JSON.stringify(n.data ?? {})],
    );
    return toNotification(rows[0]);
  }

  async listNotifications(limit: number, beforeId?: number) {
    const { rows } = beforeId
      ? await this.pool.query<Row>('SELECT * FROM app_notifications WHERE id < $1 ORDER BY id DESC LIMIT $2', [beforeId, limit])
      : await this.pool.query<Row>('SELECT * FROM app_notifications ORDER BY id DESC LIMIT $1', [limit]);
    return rows.map(toNotification);
  }

  async unreadCount() {
    const { rows } = await this.pool.query<{ n: string }>('SELECT count(*) AS n FROM app_notifications WHERE read_at IS NULL');
    return Number(rows[0].n);
  }

  async markRead(ids?: number[]) {
    if (ids?.length) await this.pool.query('UPDATE app_notifications SET read_at = now() WHERE read_at IS NULL AND id = ANY($1)', [ids]);
    else await this.pool.query('UPDATE app_notifications SET read_at = now() WHERE read_at IS NULL');
  }

  async saveDevice(d: AppDevice) {
    await this.pool.query(
      `INSERT INTO app_devices (token, platform) VALUES ($1, $2)
       ON CONFLICT (token) DO UPDATE SET platform = EXCLUDED.platform, last_seen = now()`,
      [d.token, d.platform],
    );
  }

  async removeDevice(token: string) {
    await this.pool.query('DELETE FROM app_devices WHERE token = $1', [token]);
  }

  async listDevices() {
    const { rows } = await this.pool.query<AppDevice>('SELECT token, platform FROM app_devices ORDER BY last_seen DESC');
    return rows;
  }

  async markEmailSeen(emailId: string) {
    const { rowCount } = await this.pool.query('INSERT INTO seen_job_emails (email_id) VALUES ($1) ON CONFLICT DO NOTHING', [emailId]);
    return (rowCount ?? 0) > 0;
  }
}

/** For tests. */
export class InMemoryAppStore implements AppStore {
  notifications: AppNotification[] = [];
  devices = new Map<string, AppDevice>();
  seen = new Set<string>();
  private nextId = 1;

  async addNotification(n: Pick<AppNotification, 'kind' | 'title' | 'body' | 'data'>) {
    const saved: AppNotification = { ...n, data: n.data ?? {}, id: this.nextId++, createdAt: new Date(), read: false };
    this.notifications.push(saved);
    return { ...saved };
  }
  async listNotifications(limit: number, beforeId?: number) {
    return this.notifications.filter((n) => !beforeId || n.id < beforeId).sort((a, b) => b.id - a.id).slice(0, limit).map((n) => ({ ...n }));
  }
  async unreadCount() {
    return this.notifications.filter((n) => !n.read).length;
  }
  async markRead(ids?: number[]) {
    for (const n of this.notifications) if (!ids?.length || ids.includes(n.id)) n.read = true;
  }
  async saveDevice(d: AppDevice) {
    this.devices.set(d.token, { ...d });
  }
  async removeDevice(token: string) {
    this.devices.delete(token);
  }
  async listDevices() {
    return [...this.devices.values()];
  }
  async markEmailSeen(id: string) {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    return true;
  }
}
