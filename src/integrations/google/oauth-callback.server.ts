import { createServer, Server } from 'node:http';
import { Lang, messagesFor } from '../../i18n/messages';
import { GoogleAccount, GoogleAuthError } from './google-account';

export const CALLBACK_PATH = '/oauth/google/callback';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>` +
  `<body style="font-family:system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${body}</p></body>`;

/** Receives Google's redirect when the login link is opened on the same machine Friday runs on. */
export function startOAuthCallbackServer(
  account: GoogleAccount,
  port: number,
  onResult: (error: Error | null) => void,
  lang: Lang = 'en',
): Server {
  const m = messagesFor(lang);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end();
      return;
    }
    try {
      await account.completeAuth(url.search);
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(page(m.oauthSuccessTitle, m.oauthSuccessBody));
      onResult(null);
    } catch (err) {
      res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
      const reason = err instanceof GoogleAuthError ? m.googleError[err.code] + (err.detail ? ` (${err.detail})` : '') : String((err as Error).message);
      res.end(page(m.oauthFailTitle, escapeHtml(reason)));
      onResult(err as Error);
    }
  });
  server.listen(port, '0.0.0.0');
  return server;
}
