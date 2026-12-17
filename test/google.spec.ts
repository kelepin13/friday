import { CalendarEvent, GoogleCalendar, localDate, utcOffset } from '../src/integrations/google/calendar';
import { GoogleAccount, GoogleAuthError } from '../src/integrations/google/google-account';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { SecretBox } from '../src/security/secret-box';

type Call = { url: string; init?: RequestInit };

function fakeFetch(handler: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return { ok: status < 400, status, json: async () => body };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const form = (init?: RequestInit) => new URLSearchParams(String(init?.body ?? ''));

function account(handler: Parameters<typeof fakeFetch>[0], now = () => 1_000_000) {
  const store = new InMemoryStore();
  const { impl, calls } = fakeFetch(handler);
  const google = new GoogleAccount(
    { clientId: 'cid', clientSecret: 'csecret', redirectUri: 'http://127.0.0.1:8085/oauth/google/callback', fetchImpl: impl, now },
    store,
    new SecretBox('a-long-random-test-secret'),
  );
  return { google, store, calls };
}

describe('GoogleAccount', () => {
  it('builds a read-only, offline, PKCE login URL', () => {
    const { google } = account(() => ({ body: {} }));
    const url = new URL(google.startAuth());
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/calendar.readonly');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8085/oauth/google/callback');
  });

  it('exchanges the code with the PKCE verifier and stores the refresh token encrypted', async () => {
    const { google, store, calls } = account(() => ({ body: { access_token: 'at1', refresh_token: 'rt-secret', expires_in: 3600 } }));
    const state = new URL(google.startAuth()).searchParams.get('state');
    await google.completeAuth(`http://127.0.0.1:8085/oauth/google/callback?state=${state}&code=abc&scope=x`);

    const sent = form(calls[0].init);
    expect(sent.get('grant_type')).toBe('authorization_code');
    expect(sent.get('code')).toBe('abc');
    expect(sent.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const saved = await store.getSetting('google_refresh_token');
    expect(saved).toMatch(/^v1\./);
    expect(saved).not.toContain('rt-secret');
    expect(await google.isConnected()).toBe(true);
    expect(await google.accessToken()).toBe('at1'); // cached, no second request
    expect(calls).toHaveLength(1);
  });

  it('rejects unknown or reused state', async () => {
    const { google } = account(() => ({ body: { access_token: 'at', refresh_token: 'rt' } }));
    await expect(google.completeAuth('?state=forged&code=abc')).rejects.toBeInstanceOf(GoogleAuthError);
    const state = new URL(google.startAuth()).searchParams.get('state');
    await google.completeAuth(`?state=${state}&code=abc`);
    await expect(google.completeAuth(`?state=${state}&code=abc`)).rejects.toMatchObject({ code: 'expired_link' });
  });

  it('reports a denied consent screen', async () => {
    const { google } = account(() => ({ body: {} }));
    await expect(google.completeAuth('?error=access_denied&state=x')).rejects.toThrow(/access_denied/);
  });

  it('refreshes an expired access token, and forgets a revoked refresh token', async () => {
    let clock = 1_000_000;
    let revoked = false;
    const { google, calls } = account(
      (call) => {
        const grant = form(call.init).get('grant_type');
        if (grant === 'authorization_code') return { body: { access_token: 'at1', refresh_token: 'rt', expires_in: 3600 } };
        return revoked ? { status: 400, body: { error: 'invalid_grant' } } : { body: { access_token: 'at2', expires_in: 3600 } };
      },
      () => clock,
    );
    const state = new URL(google.startAuth()).searchParams.get('state');
    await google.completeAuth(`?state=${state}&code=c`);

    clock += 3600_000; // an hour later
    expect(await google.accessToken()).toBe('at2');
    expect(form(calls[1].init).get('refresh_token')).toBe('rt');

    clock += 3600_000;
    revoked = true;
    await expect(google.accessToken()).rejects.toMatchObject({ code: 'revoked' });
    expect(await google.isConnected()).toBe(false);
  });

  it('disconnect revokes the token at Google', async () => {
    const { google, calls } = account(() => ({ body: { access_token: 'at', refresh_token: 'rt-to-revoke' } }));
    const state = new URL(google.startAuth()).searchParams.get('state');
    await google.completeAuth(`?state=${state}&code=c`);
    await google.disconnect();
    expect(calls.at(-1)!.url).toBe('https://oauth2.googleapis.com/revoke?token=rt-to-revoke');
    expect(await google.isConnected()).toBe(false);
  });
});

describe('calendar date helpers', () => {
  it('knows Jakarta is UTC+7 and rolls the date over at local midnight', () => {
    expect(utcOffset(new Date('2026-11-04T12:00:00Z'), 'Asia/Jakarta')).toBe('+07:00');
    expect(localDate(new Date('2026-11-04T18:30:00Z'), 'Asia/Jakarta')).toBe('2026-11-05'); // 01:30 WIB
    expect(localDate(new Date('2026-11-04T03:00:00Z'), 'Asia/Jakarta', 1)).toBe('2026-11-05');
  });
});

describe('GoogleCalendar', () => {
  it("lists today's events in local time, skipping cancelled and declined ones", async () => {
    const items = [
      { summary: 'Interview HENNGE', location: 'Zoom', start: { dateTime: '2026-11-04T02:00:00Z' }, end: { dateTime: '2026-11-04T03:00:00Z' } },
      { summary: 'Libur', start: { date: '2026-11-04' }, end: { date: '2026-11-05' } },
      { summary: 'Batal', status: 'cancelled', start: { dateTime: '2026-11-04T05:00:00Z' } },
      { summary: 'Ditolak', attendees: [{ self: true, responseStatus: 'declined' }], start: { dateTime: '2026-11-04T06:00:00Z' } },
    ];
    const { impl, calls } = fakeFetch(() => ({ body: { items } }));
    const fakeAccount = { accessToken: async () => 'tok', isConnected: async () => true } as unknown as GoogleAccount;
    const calendar = new GoogleCalendar(fakeAccount, 'Asia/Jakarta', () => new Date('2026-11-03T23:30:00Z'), impl);

    const events: CalendarEvent[] = await calendar.eventsForDay(0);
    expect(events).toEqual([
      { title: 'Interview HENNGE', start: '09:00', end: '10:00', location: 'Zoom' },
      { title: 'Libur', start: 'All day', end: undefined, location: undefined },
    ]);
    const indonesian = new GoogleCalendar(fakeAccount, 'Asia/Jakarta', () => new Date('2026-11-03T23:30:00Z'), impl, 'id');
    expect((await indonesian.eventsForDay(0)).map((e) => e.start)).toEqual(['09.00', 'Seharian']);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('timeMin')).toBe('2026-11-04T00:00:00+07:00'); // 06:30 WIB on the 4th
    expect(url.searchParams.get('timeMax')).toBe('2026-11-04T23:59:59+07:00');
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe('Bearer tok');
  });
});
