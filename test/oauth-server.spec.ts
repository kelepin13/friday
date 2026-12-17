import { AddressInfo } from 'node:net';
import { GoogleAccount } from '../src/integrations/google/google-account';
import { CALLBACK_PATH, startOAuthCallbackServer } from '../src/integrations/google/oauth-callback.server';

function serve(completeAuth: (q: string) => Promise<void>) {
  const results: Array<Error | null> = [];
  const server = startOAuthCallbackServer({ completeAuth } as unknown as GoogleAccount, 0, (e) => results.push(e));
  return new Promise<{ base: string; results: typeof results; close: () => void }>((resolve) =>
    server.on('listening', () => resolve({ base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, results, close: () => server.close() })),
  );
}

describe('OAuth callback server', () => {
  it('completes the login and reports success', async () => {
    const seen: string[] = [];
    const s = await serve(async (q) => void seen.push(q));
    const res = await fetch(`${s.base}${CALLBACK_PATH}?state=abc&code=xyz`);
    s.close();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Google connected');
    expect(seen).toEqual(['?state=abc&code=xyz']);
    expect(s.results).toEqual([null]);
  });

  it('shows errors escaped, so a crafted URL cannot inject HTML', async () => {
    const s = await serve(async () => { throw new Error('Google menolak: <script>alert(1)</script>'); });
    const res = await fetch(`${s.base}${CALLBACK_PATH}?error=x`);
    const body = await res.text();
    s.close();
    expect(res.status).toBe(400);
    expect(body).not.toContain('<script>');
    expect(body).toContain('&#60;script&#62;');
  });

  it('404s anything else', async () => {
    const s = await serve(async () => {});
    const res = await fetch(`${s.base}/`);
    s.close();
    expect(res.status).toBe(404);
  });
});
