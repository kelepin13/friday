import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AgentService } from '../agent/agent.service';
import { BriefingService } from '../briefing/briefing.service';
import { MailProvider } from '../integrations/google/gmail';
import { scanJobEmails } from '../jobs/job-emails';
import { MemoryStore } from '../memory/memory.store';
import { decideReplyFormat } from '../channels/telegram/telegram.helpers';
import { toWav } from '../voice/audio';
import { textForSpeech } from '../voice/speech-text';
import { TextToSpeech } from '../voice/tts';
import { Lang } from '../i18n/messages';
import { AppStore } from './app-store';
import { JwtClaims, verifyJwt } from './jwt';
import { APP_CHAT_ID } from './notifier';

export const APP_PREFIX = '/friday';
const MAX_BODY = 12 * 1024 * 1024; // a minute of 16 kHz WAV is ~2 MB; base64 adds a third
const AUDIO_TYPES = /^audio\/(wav|x-wav|wave|mpeg|mp3|aac|ogg|flac|aiff|mp4|m4a|webm)$/;

export interface AppServerOptions {
  agent: AgentService;
  store: MemoryStore;
  appStore: AppStore;
  briefing: BriefingService;
  mail: MailProvider | null;
  tts?: TextToSpeech;
  /** Same secret as the Job Hunt backend's JWT_SECRET: one login for the whole app. */
  jwtSecret: string;
  /** Only this account may use Friday (it is one person's assistant). */
  ownerEmail: string;
  lang: Lang;
  log?: (msg: string) => void;
  now?: () => number;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The mobile app's API: chat (text and voice), today's overview, notifications and push registration. */
export function createAppServer(o: AppServerOptions): Server {
  const now = o.now ?? Date.now;
  const hits = new Map<string, number[]>(); // simple per-route rate limit

  const limit = (key: string, max: number) => {
    const t = now();
    const recent = (hits.get(key) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= max) throw new HttpError(429, 'Too many requests, slow down a little.');
    recent.push(t);
    hits.set(key, recent);
  };

  const authenticate = (req: IncomingMessage): JwtClaims => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const claims = token ? verifyJwt(token, o.jwtSecret, now) : null;
    if (!claims) throw new HttpError(401, 'Please sign in again.');
    if (claims.email.toLowerCase() !== o.ownerEmail.toLowerCase()) throw new HttpError(403, 'This Friday belongs to someone else.');
    return claims;
  };

  const routes: Record<string, (req: IncomingMessage, url: URL) => Promise<unknown>> = {
    'GET /health': async () => ({ status: 'ok' }),

    'POST /chat': async (req) => {
      limit('chat', 30);
      const body = (await readJson(req)) as { text?: unknown; audio?: { mimeType?: unknown; data?: unknown } };
      const text = typeof body.text === 'string' ? body.text.slice(0, 4000) : undefined;
      let audio: { mimeType: string; data: string } | undefined;
      if (body.audio) {
        const mimeType = String(body.audio.mimeType ?? '').toLowerCase();
        if (!AUDIO_TYPES.test(mimeType) || typeof body.audio.data !== 'string') throw new HttpError(400, 'Unsupported audio. Send WAV, MP3, AAC or OGG.');
        audio = { mimeType, data: body.audio.data };
      }
      if (!audio && !text?.trim()) throw new HttpError(400, 'Send a message or a voice note.');

      const reply = await o.agent.respond(APP_CHAT_ID, audio ? { audio } : { text });
      const pending = (await o.store.getPending(APP_CHAT_ID)) !== null;
      const wantVoice = reply.voice || decideReplyFormat(await o.agent.replyMode(), Boolean(audio)) === 'voice';
      let voice: { mimeType: string; data: string } | undefined;
      if (wantVoice && o.tts && reply.text) {
        try {
          const speech = await o.tts.synthesize(textForSpeech(reply.text, o.lang));
          voice = { mimeType: 'audio/wav', data: toWav(speech.data, speech.mimeType).toString('base64') };
        } catch (err) {
          o.log?.(`Speech failed, replying in text: ${(err as Error).message}`);
        }
      }
      return { reply: reply.text, pending, ...(voice ? { voice } : {}) };
    },

    'GET /history': async (_req, url) => {
      const n = clamp(Number(url.searchParams.get('limit') ?? 50), 1, 200);
      const messages = await o.store.recentMessages(APP_CHAT_ID, n);
      return { messages, pending: (await o.store.getPending(APP_CHAT_ID)) !== null };
    },

    'POST /reset': async () => {
      await o.agent.resetConversation(APP_CHAT_ID);
      return { ok: true };
    },

    'GET /today': async () => {
      limit('today', 20);
      const [data, persona] = await Promise.all([o.briefing.gather(APP_CHAT_ID), o.agent.persona()]);
      return { ...data, user_title: persona.userTitle, assistant_name: persona.name };
    },

    'GET /job-emails': async (_req, url) => {
      limit('job-emails', 10);
      if (!o.mail || !(await o.mail.isReady())) return { connected: false, findings: [] };
      const days = clamp(Number(url.searchParams.get('days') ?? 7), 1, 30);
      return { connected: true, findings: await scanJobEmails(o.mail, o.agent.jobs, days) };
    },

    'GET /notifications': async (_req, url) => {
      const n = clamp(Number(url.searchParams.get('limit') ?? 50), 1, 200);
      const before = Number(url.searchParams.get('before')) || undefined;
      const [items, unread] = await Promise.all([o.appStore.listNotifications(n, before), o.appStore.unreadCount()]);
      return { notifications: items, unread };
    },

    'POST /notifications/read': async (req) => {
      const { ids } = (await readJson(req)) as { ids?: unknown };
      await o.appStore.markRead(Array.isArray(ids) ? ids.map(Number).filter(Number.isInteger) : undefined);
      return { ok: true };
    },

    'POST /devices': async (req) => {
      const { token, platform } = (await readJson(req)) as { token?: unknown; platform?: unknown };
      if (typeof token !== 'string' || token.length < 20 || token.length > 4096) throw new HttpError(400, 'Invalid push token.');
      await o.appStore.saveDevice({ token, platform: platform === 'ios' ? 'ios' : 'android' });
      return { ok: true };
    },

    'DELETE /devices': async (req) => {
      const { token } = (await readJson(req)) as { token?: unknown };
      if (typeof token === 'string') await o.appStore.removeDevice(token);
      return { ok: true };
    },
  };

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname.startsWith(APP_PREFIX) ? url.pathname.slice(APP_PREFIX.length) || '/' : null;
    const handler = path !== null ? routes[`${req.method} ${path.replace(/\/+$/, '') || '/'}`] : undefined;
    try {
      if (!handler) throw new HttpError(404, 'Not found');
      if (path !== '/health') authenticate(req);
      send(res, 200, await handler(req, url));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) o.log?.(`App API error on ${req.method} ${url.pathname}: ${(err as Error).message}`);
      send(res, status, { message: status === 500 ? 'Something went wrong on the server.' : (err as Error).message });
    }
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const clamp = (n: number, min: number, max: number) => (Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : min);

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'That is too large (voice notes up to about a minute).'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}
