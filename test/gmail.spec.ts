import { CALENDAR_SCOPE, GMAIL_SCOPE, GoogleAccount, GoogleAuthError } from '../src/integrations/google/google-account';
import { extractBody, Gmail } from '../src/integrations/google/gmail';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { SecretBox } from '../src/security/secret-box';

const b64 = (s: string) => Buffer.from(s).toString('base64url');

type Handler = (url: string) => { status?: number; body: unknown };
function fakeFetch(handler: Handler) {
  const urls: string[] = [];
  const impl = (async (url: string) => {
    urls.push(url);
    const { status = 200, body } = handler(url);
    return { ok: status < 400, status, json: async () => body };
  }) as unknown as typeof fetch;
  return { impl, urls };
}

async function connected(scope: string, handler: Handler) {
  const store = new InMemoryStore();
  const token = fakeFetch((url) => (url.includes('oauth2.googleapis.com/token') ? { body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope } } : handler(url)));
  const account = new GoogleAccount(
    { clientId: 'c', clientSecret: 's', redirectUri: 'http://127.0.0.1:8085/oauth/google/callback', scopes: [CALENDAR_SCOPE, GMAIL_SCOPE], fetchImpl: token.impl },
    store,
    new SecretBox('a-long-random-test-secret'),
  );
  const state = new URL(account.startAuth()).searchParams.get('state');
  await account.completeAuth(`?state=${state}&code=abc`);
  return { account, store, gmail: new Gmail(account, token.impl), urls: token.urls };
}

describe('Google scopes', () => {
  it('asks for Calendar and Gmail in one login and records what was granted', async () => {
    const { account } = await connected(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`, () => ({ body: {} }));
    expect(new URL(account.startAuth()).searchParams.get('scope')).toBe(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`);
    expect(await account.hasScope(GMAIL_SCOPE)).toBe(true);
  });

  it('knows when the user unticked Gmail', async () => {
    const { account, gmail } = await connected(CALENDAR_SCOPE, () => ({ body: {} }));
    expect(await account.hasScope(CALENDAR_SCOPE)).toBe(true);
    expect(await gmail.isReady()).toBe(false);
    await expect(gmail.search('is:unread', 5)).rejects.toMatchObject({ code: 'no_gmail_scope' });
  });

  it('treats a login from before scopes were recorded as Calendar only', async () => {
    const { account, store } = await connected(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`, () => ({ body: {} }));
    await store.setSetting('google_scopes', '');
    expect(await account.hasScope(CALENDAR_SCOPE)).toBe(true);
    expect(await account.hasScope(GMAIL_SCOPE)).toBe(false);
  });

  it('forgets granted scopes on disconnect', async () => {
    const { account } = await connected(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`, () => ({ body: {} }));
    await account.disconnect();
    expect(await account.hasScope(GMAIL_SCOPE)).toBe(false);
  });
});

describe('Gmail', () => {
  const message = (id: string, from: string, subject: string, unread = true) => ({
    id,
    snippet: 'We&#39;d like to invite you',
    labelIds: unread ? ['UNREAD', 'INBOX'] : ['INBOX'],
    internalDate: String(Date.UTC(2026, 10, 5, 3, 0)),
    payload: { headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }] },
  });

  it('searches with Gmail syntax and returns sender, subject and snippet', async () => {
    const { gmail, urls } = await connected(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`, (url) => {
      if (url.includes('/messages?')) return { body: { messages: [{ id: 'm1' }], resultSizeEstimate: 4 } };
      return { body: message('m1', 'HENNGE Recruiting <recruit@hennge.com>', 'Interview invitation') };
    });
    const found = await gmail.search('is:unread from:hennge.com', 5);
    expect(found).toEqual({
      estimatedTotal: 4,
      messages: [{ id: 'm1', from: 'HENNGE Recruiting <recruit@hennge.com>', subject: 'Interview invitation', date: '2026-11-05T03:00:00.000Z', snippet: "We'd like to invite you", unread: true }],
    });
    const list = new URL(urls.find((u) => u.includes('/messages?'))!);
    expect(list.searchParams.get('q')).toBe('is:unread from:hennge.com');
    expect(list.searchParams.get('maxResults')).toBe('5');
    expect(urls.some((u) => u.includes('/messages/m1?format=metadata'))).toBe(true);
  });

  it('reads the full text of one email', async () => {
    const { gmail } = await connected(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`, () => ({
      body: {
        ...message('m2', 'a@b.c', 'Offer'),
        payload: {
          headers: [{ name: 'From', value: 'a@b.c' }, { name: 'To', value: 'pin@x.com' }, { name: 'Subject', value: 'Offer' }],
          mimeType: 'multipart/alternative',
          parts: [{ mimeType: 'text/html', body: { data: b64('<p>Hi</p>') } }, { mimeType: 'text/plain', body: { data: b64('Hi Pin,\r\nWelcome aboard.') } }],
        },
      },
    }));
    expect(await gmail.read('m2')).toMatchObject({ to: 'pin@x.com', subject: 'Offer', body: 'Hi Pin,\nWelcome aboard.' });
  });

  it('turns a 403 into a clear "grant Gmail access" error', async () => {
    const { gmail } = await connected(`${CALENDAR_SCOPE} ${GMAIL_SCOPE}`, () => ({ status: 403, body: {} }));
    const err = await gmail.search('x', 1).catch((e) => e);
    expect(err).toBeInstanceOf(GoogleAuthError);
    expect(err.message).toMatch(/Gmail access wasn't granted/);
  });
});

describe('extractBody', () => {
  it('falls back to HTML without tags, scripts or styles', () => {
    const html = '<style>p{}</style><p>Dear Pin,</p><p>Your interview is on <b>Monday</b>&nbsp;at 10.</p><script>x()</script>';
    expect(extractBody({ mimeType: 'text/html', body: { data: b64(html) } })).toBe('Dear Pin,\nYour interview is on Monday at 10.');
  });
  it('returns an empty string when there is no text part', () => {
    expect(extractBody({ mimeType: 'image/png', body: { data: b64('x') } })).toBe('');
  });
});
