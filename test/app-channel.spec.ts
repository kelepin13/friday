import { AddressInfo } from 'node:net';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { AgentService } from '../src/agent/agent.service';
import { defineTool } from '../src/agent/tools/tool';
import { createAppServer } from '../src/app-channel/app-server';
import { InMemoryAppStore } from '../src/app-channel/app-store';
import { FcmSender, parseServiceAccount, PushSender } from '../src/app-channel/fcm';
import { JobEmailWatcher } from '../src/app-channel/job-email-watcher';
import { signJwt, verifyJwt } from '../src/app-channel/jwt';
import { APP_CHAT_ID, AppPush, Notifier } from '../src/app-channel/notifier';
import { BriefingService } from '../src/briefing/briefing.service';
import { localJobStore } from '../src/jobs/job-store';
import { messagesFor } from '../src/i18n/messages';
import { EmailSummary, MailProvider } from '../src/integrations/google/gmail';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { toWav } from '../src/voice/audio';
import { call, FakeLlm, text } from './fake-llm';
import { z } from 'zod';

const SECRET = 'jobhunt-jwt-secret-for-tests';
const NOW = Date.parse('2026-12-17T03:00:00Z');
const token = (email = 'kelvin@example.com', exp = NOW / 1000 + 3600) => signJwt({ sub: 'u1', email, exp }, SECRET);

describe('JWT shared with Job Hunt', () => {
  it('accepts valid tokens and rejects tampered, expired or foreign ones', () => {
    expect(verifyJwt(token(), SECRET, () => NOW)).toMatchObject({ sub: 'u1', email: 'kelvin@example.com' });
    expect(verifyJwt(token(), 'other-secret', () => NOW)).toBeNull();
    expect(verifyJwt(token('kelvin@example.com', NOW / 1000 - 1), SECRET, () => NOW)).toBeNull();
    const [h, , s] = token().split('.');
    expect(verifyJwt(`${h}.${Buffer.from(JSON.stringify({ sub: 'x', email: 'evil@x.com' })).toString('base64url')}.${s}`, SECRET, () => NOW)).toBeNull();
    expect(verifyJwt('nonsense', SECRET)).toBeNull();
  });
});

class FakePush implements PushSender {
  sent: Array<{ tokens: string[]; title: string; body: string; data?: Record<string, string> }> = [];
  invalid: string[] = [];
  async send(tokens: string[], m: { title: string; body: string; data?: Record<string, string> }) {
    this.sent.push({ tokens, ...m });
    return this.invalid;
  }
}

describe('notifications', () => {
  it('stores, pushes and drops uninstalled phones', async () => {
    const store = new InMemoryAppStore();
    const sender = new FakePush();
    await store.saveDevice({ token: 'phone-token-aaaaaaaaaaaaaaaaaaaa', platform: 'android' });
    await store.saveDevice({ token: 'old-phone-bbbbbbbbbbbbbbbbbbbbbbb', platform: 'android' });
    sender.invalid = ['old-phone-bbbbbbbbbbbbbbbbbbbbbbb'];
    const push = new AppPush(store, sender, messagesFor('en'));
    await push.push('reminder', '⏰ Call the bank');
    expect(sender.sent[0]).toMatchObject({ title: 'Reminder', body: '⏰ Call the bank', data: { kind: 'reminder', notification_id: '1' } });
    expect(await store.unreadCount()).toBe(1);
    expect((await store.listDevices()).map((d) => d.token)).toEqual(['phone-token-aaaaaaaaaaaaaaaaaaaa']);
  });

  it('routes app chats to the app and owner messages to every channel', async () => {
    const store = new InMemoryAppStore();
    const tg = { ownerChatId: '111', sent: [] as string[], async notify(chat: string, t: string) { this.sent.push(`${chat}:${t}`); } };
    const notifier = new Notifier(tg, new AppPush(store, null, messagesFor('en')));
    await notifier.notify(APP_CHAT_ID, 'from app reminder', 'reminder');
    await notifier.notify('111', 'from telegram reminder', 'reminder');
    await notifier.notifyOwner('Good morning', 'briefing');
    expect(tg.sent).toEqual(['111:from telegram reminder', '111:Good morning']);
    expect(store.notifications.map((n) => `${n.kind}:${n.body}`)).toEqual(['reminder:from app reminder', 'briefing:Good morning']);
    expect(notifier.ownerChatId).toBe(APP_CHAT_ID);
    expect(new Notifier(tg, null).ownerChatId).toBe('111');
  });
});

describe('FCM sender', () => {
  it('signs a service-account token and sends one message per phone', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sa = parseServiceAccount(Buffer.from(JSON.stringify({
      project_id: 'friday-app', client_email: 'push@friday-app.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    })).toString('base64'));
    const calls: Array<{ url: string; body: string }> = [];
    const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body) });
      if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'ACCESS', expires_in: 3600 }), { status: 200 });
      if (String(init.body).includes('gone-token')) return new Response('{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}', { status: 404 });
      return new Response('{}', { status: 200 });
    });
    const fcm = new FcmSender(sa, fetchImpl as any, () => NOW);
    const invalid = await fcm.send(['good-token', 'gone-token'], { title: 'Reminder', body: 'Call the bank', data: { kind: 'reminder' } });
    expect(invalid).toEqual(['gone-token']);
    const assertion = new URLSearchParams(calls[0].body).get('assertion')!;
    const [h, p, sig] = assertion.split('.');
    expect(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, sig, 'base64url')).toBe(true);
    expect(JSON.parse(Buffer.from(p, 'base64url').toString())).toMatchObject({ iss: 'push@friday-app.iam.gserviceaccount.com', scope: expect.stringContaining('firebase.messaging') });
    const msg = JSON.parse(calls[1].body).message;
    expect(calls[1].url).toContain('/projects/friday-app/messages:send');
    expect(msg).toMatchObject({ token: 'good-token', notification: { title: 'Reminder', body: 'Call the bank' }, data: { kind: 'reminder' } });
  });
});

describe('job email watcher', () => {
  it('pushes each new job email once, quietly remembering old ones', async () => {
    const store = new InMemoryStore();
    await store.addJob({ company: 'Nordwave', role: 'Backend Developer', status: 'applied', location: null, url: null, appliedOn: null, nextAction: null, nextActionOn: null, notes: null });
    const email = (id: string, at: string, over: Partial<EmailSummary> = {}): EmailSummary => ({
      id, from: 'Nordwave <jobs@nordwave.com>', subject: 'Your application', date: at, snippet: 'Unfortunately we chose other candidates', unread: true, ...over,
    });
    let inbox = [email('old', '2026-12-10T00:00:00Z'), email('new', '2026-12-17T02:50:00Z')];
    const mail: MailProvider = { isReady: async () => true, search: async () => ({ messages: inbox, estimatedTotal: inbox.length }), read: async () => { throw new Error('x'); } };
    const appStore = new InMemoryAppStore();
    const sender = new FakePush();
    await appStore.saveDevice({ token: 'phone-token-aaaaaaaaaaaaaaaaaaaa', platform: 'android' });
    const watcher = new JobEmailWatcher(mail, localJobStore(store), appStore, new AppPush(appStore, sender, messagesFor('en')), messagesFor('en'), () => NOW);
    expect(await watcher.check()).toBe(1);
    expect(sender.sent[0]).toMatchObject({ title: 'Nordwave: rejection', data: { email_id: 'new', application_id: '1', suggested_status: 'rejected' } });
    expect(sender.sent[0].body).toContain('Tap to mark it as rejected');
    expect(await watcher.check()).toBe(0); // already announced
    inbox = [...inbox, email('newer', '2026-12-17T02:59:00Z', { from: 'talent@other.io', subject: 'Interview invitation', snippet: 'your availability' })];
    expect(await watcher.check()).toBe(1);
    expect(sender.sent[1].title).toBe('talent@other.io: interview invite');
  });
});

describe('app API', () => {
  async function start(script: ConstructorParameters<typeof FakeLlm>[0], tools = [] as any[]) {
    const store = new InMemoryStore();
    const llm = new FakeLlm(script);
    const agent = new AgentService(llm, store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools, now: () => new Date(NOW) });
    const weather = { forecast: async () => ({ place: 'Tangerang', description: 'light rain', tempMin: 24, tempMax: 31, rainChance: 70, rainyHours: ['14:00–16:00'] }) } as any;
    const briefing = new BriefingService(agent, weather, null, 'Asia/Jakarta', () => new Date(NOW), () => {}, 'en', { store });
    const appStore = new InMemoryAppStore();
    const tts = { synthesize: async () => ({ data: Buffer.alloc(4800), mimeType: 'audio/L16;rate=24000' }) };
    const server = createAppServer({ agent, store, appStore, briefing, mail: null, tts, jwtSecret: SECRET, ownerEmail: 'Kelvin@example.com', lang: 'en', now: () => NOW });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/friday`;
    const api = async (method: string, path: string, body?: unknown, auth = token()) => {
      const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: (await res.json()) as any };
    };
    return { server, api, llm, appStore, store };
  }

  it('only lets the owner in', async () => {
    const { server, api } = await start([]);
    expect((await api('GET', '/notifications', undefined, 'bad')).status).toBe(401);
    expect((await api('GET', '/notifications', undefined, token('someone@else.com'))).status).toBe(403);
    expect((await api('GET', '/health', undefined, '')).status).toBe(200);
    expect((await api('GET', '/nope')).status).toBe(404);
    server.close();
  });

  it('chats, keeps app history separate and flags confirmations', async () => {
    const del = defineTool({
      spec: { name: 'forget_everything', description: 'x', parameters: { type: 'object', properties: {} } },
      args: z.object({}).passthrough(),
      requiresConfirmation: true,
      describe: async () => 'Forget everything',
      run: async () => ({ ok: true }),
    });
    const { server, api, store } = await start([text('Hello Pin!'), call('forget_everything')], [del]);
    expect((await api('POST', '/chat', { text: 'hi' })).body).toEqual({ reply: 'Hello Pin!', pending: false });
    const ask = await api('POST', '/chat', { text: 'forget everything' });
    expect(ask.body).toMatchObject({ pending: true, reply: expect.stringContaining('Forget everything') });
    expect((await api('POST', '/chat', { text: 'yes' })).body).toMatchObject({ pending: false, reply: 'Done, Pin.' });
    expect((await store.recentMessages(APP_CHAT_ID, 10)).length).toBe(6);
    const history = await api('GET', '/history?limit=2');
    expect(history.body.messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    expect((await api('POST', '/chat', {})).status).toBe(400);
    server.close();
  });

  it('answers a voice note with a playable WAV', async () => {
    const { server, api, llm } = await start([text('It will rain at 2pm.')]);
    const res = await api('POST', '/chat', { audio: { mimeType: 'audio/wav', data: Buffer.from('RIFFxxxxWAVE').toString('base64') } });
    expect(res.body.reply).toBe('It will rain at 2pm.');
    expect(res.body.voice.mimeType).toBe('audio/wav');
    expect(Buffer.from(res.body.voice.data, 'base64').subarray(0, 4).toString()).toBe('RIFF');
    expect(llm.requests[0].turns.at(-1)!.parts[0]).toMatchObject({ type: 'audio', mimeType: 'audio/wav' });
    expect((await api('POST', '/chat', { audio: { mimeType: 'application/pdf', data: 'x' } })).status).toBe(400);
    server.close();
  });

  it('serves today, notifications and device registration', async () => {
    const { server, api, appStore } = await start([]);
    const today = await api('GET', '/today');
    expect(today.body).toMatchObject({ weather: { description: 'light rain' }, calendar: 'not_configured', user_title: 'Pin' });
    await appStore.addNotification({ kind: 'reminder', title: 'Reminder', body: 'Call the bank', data: {} });
    await appStore.addNotification({ kind: 'briefing', title: 'Good morning', body: '…', data: {} });
    const list = await api('GET', '/notifications');
    expect(list.body.unread).toBe(2);
    expect(list.body.notifications.map((n: any) => n.kind)).toEqual(['briefing', 'reminder']);
    await api('POST', '/notifications/read', { ids: [1] });
    expect((await api('GET', '/notifications')).body.unread).toBe(1);
    expect((await api('POST', '/devices', { token: 'short' })).status).toBe(400);
    await api('POST', '/devices', { token: 'fcm-token-0123456789abcdefghij', platform: 'android' });
    expect(await appStore.listDevices()).toEqual([{ token: 'fcm-token-0123456789abcdefghij', platform: 'android' }]);
    expect((await api('GET', '/job-emails')).body).toEqual({ connected: false, findings: [] });
    server.close();
  });
});

describe('toWav', () => {
  it('adds a header to raw PCM and leaves WAV alone', () => {
    const wav = toWav(Buffer.alloc(480), 'audio/L16;rate=24000');
    expect(wav.length).toBe(524);
    expect(wav.readUInt32LE(24)).toBe(24000);
    expect(toWav(wav, 'audio/wav')).toBe(wav);
  });
});
