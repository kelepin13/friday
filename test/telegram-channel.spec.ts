import type { Update } from 'grammy/types';
import { AgentService } from '../src/agent/agent.service';
import { CORE_TOOLS } from '../src/agent/tools/core.tools';
import { VOICE_TOOLS } from '../src/agent/tools/voice.tools';
import { TelegramChannel } from '../src/channels/telegram/telegram.channel';
import { BriefingService } from '../src/briefing/briefing.service';
import { GoogleAccount } from '../src/integrations/google/google-account';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { TextToSpeech } from '../src/voice/tts';
import { call, FakeLlm, text } from './fake-llm';

const PIN = 111;
const STRANGER = 999;

/** A channel whose Bot API calls are captured instead of sent to Telegram. */
interface Extras {
  tts?: TextToSpeech;
  briefing?: BriefingService;
  google?: GoogleAccount | null;
}

const workingTts: TextToSpeech = { synthesize: async (t) => ({ data: Buffer.from(`pcm:${t}`), mimeType: 'audio/L16;rate=24000' }) };

function setup(allowedUserIds: string[], script = [text('Siap, Boss.')], extras: Extras & { language?: 'en' | 'id' } = { tts: workingTts }) {
  const llm = new FakeLlm(script);
  const agent = new AgentService(llm, new InMemoryStore(), {
    language: extras.language,
    defaultName: 'Friday',
    defaultUserTitle: 'Boss',
    timezone: 'Asia/Jakarta',
    historyLimit: 20,
    tools: [...CORE_TOOLS, ...VOICE_TOOLS],
  });
  const spoken: string[] = [];
  const channel = new TelegramChannel(agent, {
    token: '123:test',
    allowedUserIds,
    log: () => {},
    ...extras,
    toOgg: async (audio) => {
      spoken.push(audio.toString());
      return Buffer.from('OggS-fake');
    },
  });
  const sent: Array<{ method: string; payload: Record<string, unknown> }> = [];
  channel.bot.botInfo = {
    id: 1, is_bot: true, first_name: 'Friday', username: 'friday_test_bot',
    can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false,
    can_connect_to_business: false, has_main_web_app: false,
  } as typeof channel.bot.botInfo;
  channel.bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, payload: payload as Record<string, unknown> });
    if (method === 'getFile') return { ok: true, result: { file_id: 'v1', file_unique_id: 'u1', file_path: 'voice/file_1.oga' } } as never;
    return { ok: true, result: true } as never;
  });
  const replies = () => sent.filter((s) => s.method === 'sendMessage').map((s) => s.payload.text as string);
  const voices = () => sent.filter((s) => s.method === 'sendVoice').map((s) => s.payload);
  return { channel, llm, agent, replies, voices, spoken, sent };
}

let updateId = 1;
function message(from: number, textBody: string): Update {
  const entities = textBody.startsWith('/') ? [{ type: 'bot_command' as const, offset: 0, length: textBody.split(' ')[0].length }] : undefined;
  return {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: from, type: 'private', first_name: 'Pin' },
      from: { id: from, is_bot: false, first_name: 'Pin' },
      text: textBody,
      entities,
    },
  };
}

function voiceMessage(from: number): Update {
  return {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 1_700_000_000,
      chat: { id: from, type: 'private', first_name: 'Pin' },
      from: { id: from, is_bot: false, first_name: 'Pin' },
      voice: { file_id: 'v1', file_unique_id: 'u1', duration: 3, mime_type: 'audio/ogg', file_size: 9000 },
    },
  };
}

describe('TelegramChannel', () => {
  beforeEach(() => {
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, arrayBuffer: async () => new TextEncoder().encode('OggS-voice').buffer } as Response);
  });
  afterEach(() => jest.restoreAllMocks());

  it('in setup mode, tells the sender their ID and does not call the model', async () => {
    const { channel, llm, replies } = setup([]);
    await channel.bot.handleUpdate(message(PIN, 'halo'));
    expect(replies()[0]).toContain('Your Telegram user ID: 111');
    expect(replies()[0]).toContain('TELEGRAM_ALLOWED_USER_IDS=111');
    expect(llm.requests).toHaveLength(0);
  });

  it('ignores strangers completely', async () => {
    const { channel, llm, replies } = setup(['111']);
    await channel.bot.handleUpdate(message(STRANGER, 'halo'));
    expect(replies()).toEqual([]);
    expect(llm.requests).toHaveLength(0);
  });

  it('passes the owner’s text to the agent and replies', async () => {
    const { channel, llm, replies } = setup(['111']);
    await channel.bot.handleUpdate(message(PIN, 'ingatkan aku nanti'));
    expect(replies()).toEqual(['Siap, Boss.']);
    expect(llm.requests[0].turns.at(-1)!.parts[0]).toEqual({ type: 'text', text: 'ingatkan aku nanti' });
  });

  it('/name renames the assistant and /callme changes how it addresses you (Indonesian aliases work too)', async () => {
    const { channel, agent, replies } = setup(['111']);
    await channel.bot.handleUpdate(message(PIN, '/nama Karen'));
    await channel.bot.handleUpdate(message(PIN, '/panggil Pin'));
    expect(replies()).toEqual(['Very well. From now on my name is Karen.', 'Understood, Pin.']);
    expect(await agent.persona()).toEqual({ name: 'Karen', userTitle: 'Pin' });
  });

  it('/name without a name shows an example', async () => {
    const { channel, replies } = setup(['111']);
    await channel.bot.handleUpdate(message(PIN, '/name'));
    expect(replies()).toEqual(['Example: /name Friday']);
  });

  it('/ingatan lists saved facts without calling the model', async () => {
    const { channel, agent, llm, replies } = setup(['111']);
    await channel.bot.handleUpdate(message(PIN, '/memory'));
    expect(replies()[0]).toMatch(/don't remember anything yet/);
    await (agent as unknown as { store: InMemoryStore }).store.addFact('Suka kopi');
    await channel.bot.handleUpdate(message(PIN, '/ingatan'));
    expect(replies()[1]).toContain('#1 Suka kopi');
    expect(llm.requests).toHaveLength(0);
  });

  it('/help introduces the assistant by its current name', async () => {
    const { channel, replies } = setup(['111']);
    await channel.bot.handleUpdate(message(PIN, '/help'));
    expect(replies()[0]).toMatch(/^Hello Boss, I'm Friday\./);
  });

  it('speaks Indonesian when LANGUAGE=id', async () => {
    const { channel, replies } = setup(['111'], [], { tts: workingTts, language: 'id' });
    await channel.bot.handleUpdate(message(PIN, '/help'));
    await channel.bot.handleUpdate(message(PIN, '/name Karen')); // English command names work in Indonesian mode too
    expect(replies()[0]).toMatch(/^Halo Boss, saya Friday\./);
    expect(replies()[1]).toBe('Baik. Mulai sekarang nama saya Karen.');
  });

  describe('voice replies', () => {
    it('answers a voice note with a voice note, captioned with the text', async () => {
      const { channel, llm, voices, replies, spoken } = setup(['111'], [text('Cuaca cerah, Boss.')]);
      await channel.bot.handleUpdate(voiceMessage(PIN));
      expect(llm.requests[0].turns.at(-1)!.parts[0]).toEqual({ type: 'audio', mimeType: 'audio/ogg', data: Buffer.from('OggS-voice').toString('base64') });
      expect(voices()).toHaveLength(1);
      expect(voices()[0].caption).toBe('Cuaca cerah, Boss.');
      expect(spoken).toEqual(['pcm:Cuaca cerah, Boss.']);
      expect(replies()).toEqual([]);
    });

    it('answers text with text by default', async () => {
      const { channel, voices, replies } = setup(['111']);
      await channel.bot.handleUpdate(message(PIN, 'halo'));
      expect(replies()).toEqual(['Siap, Boss.']);
      expect(voices()).toEqual([]);
    });

    it('/voice always makes every reply a voice note; /suara mati (Indonesian alias) makes them text', async () => {
      const { channel, voices, replies } = setup(['111'], [text('Satu.'), text('Dua.')]);
      await channel.bot.handleUpdate(message(PIN, '/voice always'));
      await channel.bot.handleUpdate(message(PIN, 'halo'));
      expect(voices()).toHaveLength(1);
      await channel.bot.handleUpdate(message(PIN, '/suara mati'));
      await channel.bot.handleUpdate(voiceMessage(PIN));
      expect(voices()).toHaveLength(1);
      expect(replies()).toEqual(["Done. I'll reply: always voice.", "Done. I'll reply: always text.", 'Dua.']);
    });

    it('speaks when asked in a text message ("jawab pakai voice note")', async () => {
      const { channel, voices, replies } = setup(['111'], [call('reply_with_voice'), text('Tentu, Boss. Ini suara saya.')]);
      await channel.bot.handleUpdate(message(PIN, 'jawab pakai voice note'));
      expect(voices()).toHaveLength(1);
      expect(voices()[0].caption).toBe('Tentu, Boss. Ini suara saya.');
      expect(replies()).toEqual([]);
    });

    it('falls back to text when speech fails, so the reply is not lost', async () => {
      const broken: TextToSpeech = { synthesize: async () => { throw new Error('TTS quota'); } };
      const { channel, replies, voices } = setup(['111'], [text('Tetap terkirim.')], { tts: broken });
      await channel.bot.handleUpdate(voiceMessage(PIN));
      expect(voices()).toEqual([]);
      expect(replies()).toEqual(['Tetap terkirim.']);
    });

    it('sends long replies as a voice note plus the full text', async () => {
      const long = 'Panjang sekali. '.repeat(100);
      const { channel, replies, voices } = setup(['111'], [text(long)]);
      await channel.bot.handleUpdate(voiceMessage(PIN));
      expect(voices()[0].caption).toBeUndefined();
      expect(replies().join('')).toBe(long.trim());
    });
  });

  describe('morning briefing and Google', () => {
    const briefing = { compose: async () => 'Selamat pagi, Boss. Cerah, 25–33°C.' } as unknown as BriefingService;

    it('/morning sends the briefing now', async () => {
      const { channel, replies } = setup(['111'], [], { tts: workingTts, briefing });
      await channel.bot.handleUpdate(message(PIN, '/morning'));
      expect(replies()).toEqual(['Selamat pagi, Boss. Cerah, 25–33°C.']);
    });

    it('notifyOwner sends to the first allowed user, as voice when reply mode is "always voice"', async () => {
      const { channel, agent, sent } = setup(['111', '222'], []);
      await channel.notifyOwner('Pagi!');
      expect(sent.at(-1)).toMatchObject({ method: 'sendMessage', payload: { chat_id: '111', text: 'Pagi!' } });
      await agent.setReplyMode('voice');
      await channel.notifyOwner('Pagi lagi!');
      expect(sent.at(-1)).toMatchObject({ method: 'sendVoice', payload: { chat_id: '111', caption: 'Pagi lagi!' } });
    });

    it('/google explains setup when Google is not configured', async () => {
      const { channel, replies } = setup(['111'], [], { tts: workingTts, google: null });
      await channel.bot.handleUpdate(message(PIN, '/google'));
      expect(replies()[0]).toMatch(/GOOGLE_CLIENT_ID/);
    });

    it('/google sends a login link, and a pasted redirect URL completes the login without reaching the model', async () => {
      const completed: string[] = [];
      const google = {
        isConnected: async () => false,
        startAuth: () => 'https://accounts.google.com/o/oauth2/v2/auth?state=s1',
        completeAuth: async (u: string) => void completed.push(u),
      } as unknown as GoogleAccount;
      const { channel, replies, llm } = setup(['111'], [], { tts: workingTts, google });
      await channel.bot.handleUpdate(message(PIN, '/google'));
      expect(replies()[0]).toContain('https://accounts.google.com/o/oauth2/v2/auth?state=s1');
      await channel.bot.handleUpdate(message(PIN, 'http://127.0.0.1:8085/oauth/google/callback?state=s1&code=abc'));
      expect(completed).toEqual(['http://127.0.0.1:8085/oauth/google/callback?state=s1&code=abc']);
      expect(replies()[1]).toMatch(/Google is connected/);
      expect(llm.requests).toHaveLength(0);
    });
  });
});
