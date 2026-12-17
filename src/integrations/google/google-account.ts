import { createHash, randomBytes } from 'node:crypto';
import { GoogleErrorCode, MESSAGES } from '../../i18n/messages';
import { MemoryStore } from '../../memory/memory.store';
import { SecretBox } from '../../security/secret-box';

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
/** Read and create/edit events (not calendar settings or sharing). Replaces CALENDAR_SCOPE when CALENDAR_WRITE=on. */
export const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const TOKEN_SETTING = 'google_refresh_token';
/** Space-separated scopes the user actually granted (Google lets them untick some). */
const SCOPES_SETTING = 'google_scopes';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const PENDING_TTL_MS = 15 * 60 * 1000;

/** `code` picks the user-facing message; `message` is English, for logs and the model. */
export class GoogleAuthError extends Error {
  constructor(
    readonly code: GoogleErrorCode,
    readonly detail?: string,
  ) {
    super(`${MESSAGES.en.googleError[code]}${detail ? ` (${detail})` : ''}`);
  }
}

/** A raw error from Google's token endpoint ("invalid_grant", "invalid_client", ...). */
export class TokenEndpointError extends Error {
  constructor(readonly error: string) {
    super(`Google token error: ${error}`);
  }
}

export interface GoogleAccountOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** Read-only scopes to ask for. Default: Calendar only. */
  scopes?: string[];
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/**
 * OAuth for a "Desktop app" client: loopback redirect + PKCE. Calendar (read-only, or events when creating is on) and optionally read-only Gmail.
 * The refresh token is stored encrypted; access tokens live only in memory.
 */
export class GoogleAccount {
  private readonly pending = new Map<string, { verifier: string; expires: number }>();
  private access: { token: string; expires: number } | null = null;
  /** One refresh at a time: parallel Gmail/Calendar calls wait for the same request. */
  private refreshing: Promise<string> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(
    private readonly options: GoogleAccountOptions,
    private readonly store: MemoryStore,
    private readonly box: SecretBox,
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  get requestedScopes(): string[] {
    return this.options.scopes?.length ? this.options.scopes : [CALENDAR_SCOPE];
  }

  /** Whether the user granted `scope` when they connected. */
  async hasScope(scope: string): Promise<boolean> {
    if (!(await this.isConnected())) return false;
    const granted = await this.store.getSetting(SCOPES_SETTING);
    // Connected before scopes were recorded: that login only ever asked for Calendar.
    if (granted === null || granted === '') return scope === CALENDAR_SCOPE;
    return granted.split(/\s+/).includes(scope);
  }

  /** The link to open in a browser. Valid for 15 minutes. */
  startAuth(): string {
    const state = randomBytes(16).toString('hex');
    const verifier = randomBytes(32).toString('base64url');
    this.pending.set(state, { verifier, expires: this.now() + PENDING_TTL_MS });
    const params = new URLSearchParams({
      client_id: this.options.clientId,
      redirect_uri: this.options.redirectUri,
      response_type: 'code',
      scope: this.requestedScopes.join(' '),
      include_granted_scopes: 'true',
      access_type: 'offline',
      prompt: 'consent',
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    return `${AUTH_URL}?${params}`;
  }

  /** Accepts the full redirect URL (from the browser's address bar) or just its query string. */
  async completeAuth(redirected: string): Promise<void> {
    const query = redirected.includes('?') ? redirected.slice(redirected.indexOf('?') + 1) : redirected;
    const params = new URLSearchParams(query.trim());
    if (params.get('error')) throw new GoogleAuthError('denied', params.get('error') ?? undefined);
    const code = params.get('code');
    const state = params.get('state');
    const entry = state ? this.pending.get(state) : undefined;
    if (!code || !state || !entry || entry.expires < this.now()) {
      throw new GoogleAuthError('expired_link');
    }
    this.pending.delete(state);

    const tokens = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      code_verifier: entry.verifier,
      redirect_uri: this.options.redirectUri,
    });
    if (!tokens.refresh_token) throw new GoogleAuthError('no_refresh_token');
    await this.store.setSetting(TOKEN_SETTING, this.box.seal(tokens.refresh_token));
    await this.store.setSetting(SCOPES_SETTING, tokens.scope ?? params.get('scope') ?? this.requestedScopes.join(' '));
    this.cache(tokens);
  }

  async isConnected(): Promise<boolean> {
    return Boolean(await this.store.getSetting(TOKEN_SETTING));
  }

  async disconnect(): Promise<void> {
    const sealed = await this.store.getSetting(TOKEN_SETTING);
    await this.store.setSetting(TOKEN_SETTING, '');
    await this.store.setSetting(SCOPES_SETTING, '');
    this.access = null;
    if (sealed) {
      const token = this.box.open(sealed);
      await this.fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => {});
    }
  }

  async accessToken(): Promise<string> {
    if (this.access && this.access.expires > this.now() + 60_000) return this.access.token;
    this.refreshing ??= this.refreshAccessToken().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async refreshAccessToken(): Promise<string> {
    const sealed = await this.store.getSetting(TOKEN_SETTING);
    if (!sealed) throw new GoogleAuthError('not_connected');
    try {
      const tokens = await this.tokenRequest({ grant_type: 'refresh_token', refresh_token: this.box.open(sealed) });
      this.cache(tokens);
      return tokens.access_token;
    } catch (err) {
      if (err instanceof TokenEndpointError && err.error === 'invalid_grant') {
        await this.store.setSetting(TOKEN_SETTING, '');
        throw new GoogleAuthError('revoked');
      }
      throw err;
    }
  }

  private cache(tokens: { access_token: string; expires_in?: number }) {
    this.access = { token: tokens.access_token, expires: this.now() + (tokens.expires_in ?? 3600) * 1000 };
  }

  private async tokenRequest(
    body: Record<string, string>,
  ): Promise<{ access_token: string; refresh_token?: string; expires_in?: number; scope?: string }> {
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.options.clientId, client_secret: this.options.clientSecret, ...body }),
    });
    const json = (await res.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
    if (!res.ok || !json.access_token) throw new TokenEndpointError(json.error ?? String(res.status));
    return json as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
  }
}
