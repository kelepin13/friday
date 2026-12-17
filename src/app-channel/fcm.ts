import { createSign } from 'node:crypto';

export interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface PushMessage {
  title: string;
  body: string;
  /** String values only (FCM data payload). */
  data?: Record<string, string>;
}

export interface PushSender {
  /** Sends to every token; returns the tokens FCM says are no longer valid (uninstalled app). */
  send(tokens: string[], message: PushMessage): Promise<string[]>;
}

/** Reads FIREBASE_SERVICE_ACCOUNT: the JSON itself, or the same JSON base64-encoded. */
export function parseServiceAccount(raw: string): ServiceAccount {
  const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
  const sa = JSON.parse(text) as ServiceAccount;
  if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT is missing project_id, client_email or private_key');
  return sa;
}

/** Firebase Cloud Messaging HTTP v1, authenticated with a service account (no SDK needed). */
export class FcmSender implements PushSender {
  private access: { token: string; expires: number } | null = null;

  constructor(
    private readonly account: ServiceAccount,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async send(tokens: string[], m: PushMessage): Promise<string[]> {
    if (!tokens.length) return [];
    const access = await this.accessToken();
    const invalid: string[] = [];
    await Promise.all(
      tokens.map(async (token) => {
        const res = await this.fetchImpl(`https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            message: {
              token,
              notification: { title: m.title, body: m.body.length > 900 ? `${m.body.slice(0, 900)}…` : m.body },
              data: m.data ?? {},
              android: { priority: 'HIGH', notification: { channel_id: 'friday' } },
              apns: { payload: { aps: { sound: 'default' } } },
            },
          }),
        });
        if (res.ok) return;
        const text = await res.text().catch(() => '');
        if (res.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(text)) invalid.push(token);
        else throw new Error(`FCM error ${res.status}: ${text.slice(0, 200)}`);
      }),
    );
    return invalid;
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.expires > this.now() + 60_000) return this.access.token;
    const iat = Math.floor(this.now() / 1000);
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({
      iss: this.account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(this.account.private_key, 'base64url');
    const res = await this.fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
    });
    const json = (await res.json()) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !json.access_token) throw new Error(`Firebase login failed: ${json.error ?? res.status}`);
    this.access = { token: json.access_token, expires: this.now() + (json.expires_in ?? 3600) * 1000 };
    return json.access_token;
  }
}
