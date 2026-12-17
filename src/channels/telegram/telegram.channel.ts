import { Bot, Context, InputFile } from 'grammy';
import { AgentService, ReplyMode } from '../../agent/agent.service';
import { BriefingService } from '../../briefing/briefing.service';
import { WeeklyReportService } from '../../briefing/weekly-report';
import { GoogleAccount, GoogleAuthError } from '../../integrations/google/google-account';
import { Lang, Messages, messagesFor } from '../../i18n/messages';
import { describeWhen } from '../../reminders/time';
import { toOggOpus } from '../../voice/audio';
import { textForSpeech } from '../../voice/speech-text';
import { TextToSpeech } from '../../voice/tts';
import {
  commandArgument,
  decideAccess,
  decideReplyFormat,
  looksLikeOAuthRedirect,
  parseReplyMode,
  ReplyFormat,
  splitMessage,
} from './telegram.helpers';

const MAX_VOICE_BYTES = 15 * 1024 * 1024;
const CAPTION_LIMIT = 1024;

/** Command names per language. Both sets always work; the menu shows the configured language's. */
const COMMANDS = {
  en: {
    morning: 'morning', voice: 'voice', name: 'name', callme: 'callme', memory: 'memory', reset: 'reset', disconnect: 'google_disconnect',
    reminders: 'reminders', notes: 'notes', jobs: 'jobs', weekly: 'weekly',
  },
  id: {
    morning: 'pagi', voice: 'suara', name: 'nama', callme: 'panggil', memory: 'ingatan', reset: 'lupa', disconnect: 'google_putus',
    reminders: 'pengingat', notes: 'catatan', jobs: 'lamaran', weekly: 'mingguan',
  },
} as const;
type CommandKey = keyof (typeof COMMANDS)['en'];
const both = (key: CommandKey) => [COMMANDS.en[key], COMMANDS.id[key]];

export interface TelegramOptions {
  token: string;
  allowedUserIds: string[];
  log: (msg: string) => void;
  tts?: TextToSpeech;
  toOgg?: (audio: Buffer, mimeType: string) => Promise<Buffer>;
  briefing?: BriefingService;
  weekly?: WeeklyReportService;
  /** null when Google is not configured in .env */
  google?: GoogleAccount | null;
  language?: Lang;
}

/** Telegram adapter: turns Telegram updates into agent calls. Uses long polling, so no public URL is needed. */
export class TelegramChannel {
  readonly bot: Bot;
  private readonly toOgg: (audio: Buffer, mimeType: string) => Promise<Buffer>;
  private readonly lang: Lang;
  private readonly m: Messages;

  constructor(
    private readonly agent: AgentService,
    private readonly options: TelegramOptions,
  ) {
    this.bot = new Bot(options.token);
    this.toOgg = options.toOgg ?? toOggOpus;
    this.lang = options.language ?? 'en';
    this.m = messagesFor(this.lang);
    this.register();
  }

  /** The private chat with the first allowed user: where the morning briefing goes. */
  get ownerChatId(): string | null {
    return this.options.allowedUserIds[0] ?? null;
  }

  async start(): Promise<void> {
    const c = COMMANDS[this.lang];
    const d = this.m.commandMenu;
    await this.bot.api.setMyCommands([
      { command: 'help', description: d.help },
      { command: c.morning, description: d.morning },
      { command: c.reminders, description: d.reminders },
      { command: c.notes, description: d.notes },
      { command: c.jobs, description: d.jobs },
      { command: c.weekly, description: d.weekly },
      { command: c.voice, description: d.voice },
      { command: 'google', description: d.google },
      { command: c.memory, description: d.memory },
      { command: c.name, description: d.name },
      { command: c.callme, description: d.callme },
      { command: c.reset, description: d.reset },
    ]);
    const me = await this.bot.api.getMe();
    this.options.log(`Telegram bot @${me.username} is listening`);
    // Not awaited: start() resolves only when polling stops.
    void this.bot.start({ drop_pending_updates: false });
  }

  async stop(): Promise<void> {
    await this.bot.stop();
  }

  /** Fixed phrases in the configured language (used for notices from outside the channel). */
  get messages(): Messages {
    return this.m;
  }

  /** Sends a message on Friday's own initiative (briefing, notices). Voice when the reply mode is "always voice". */
  async notifyOwner(text: string): Promise<void> {
    const chatId = this.ownerChatId;
    if (!chatId) return;
    await this.notify(chatId, text);
  }

  /** Like notifyOwner, to a given chat (reminders go back to the chat they were set in). */
  async notify(chatId: string, text: string): Promise<void> {
    const format: ReplyFormat = (await this.agent.replyMode()) === 'voice' ? 'voice' : 'text';
    await this.send(chatId, text, format);
  }

  private register(): void {
    const { bot, agent, m } = this;

    bot.use(async (ctx, next) => {
      const access = decideAccess(this.options.allowedUserIds, ctx.from?.id);
      if (access === 'allow') return next();
      if (access === 'setup' && ctx.message) {
        await ctx.reply(m.setup(ctx.from?.id));
      }
      // 'deny': stay silent so strangers learn nothing about the bot.
    });

    bot.command(['start', 'help'], async (ctx) => {
      const { name, userTitle } = await agent.persona();
      await ctx.reply(m.help(name, userTitle));
    });

    bot.command(both('name'), async (ctx) => {
      const name = commandArgument(ctx.message?.text);
      if (!name) return void (await ctx.reply(m.renameExample));
      await agent.rename(name);
      await ctx.reply(m.renamed(name));
    });

    bot.command(both('callme'), async (ctx) => {
      const title = commandArgument(ctx.message?.text);
      if (!title) return void (await ctx.reply(m.titleExample));
      await agent.setUserTitle(title);
      await ctx.reply(m.titleSet(title));
    });

    bot.command(both('voice'), async (ctx) => {
      const arg = commandArgument(ctx.message?.text);
      if (!arg) return void (await ctx.reply(m.replyModeNow(m.replyModeLabel[await agent.replyMode()])));
      const mode = parseReplyMode(arg);
      if (!mode) return void (await ctx.reply(m.replyModeUsage));
      if (mode !== 'text' && !this.options.tts) return void (await ctx.reply(m.voiceUnavailable));
      await agent.setReplyMode(mode);
      await ctx.reply(m.replyModeSet(m.replyModeLabel[mode]));
    });

    bot.command(both('memory'), async (ctx) => {
      const facts = await agent.facts();
      await this.send(
        String(ctx.chat.id),
        facts.length ? m.memoryList(facts.map((f) => `#${f.id} ${f.content}`).join('\n')) : m.memoryEmpty,
        'text',
      );
    });

    bot.command(both('reminders'), async (ctx) => {
      const list = await agent.reminders(String(ctx.chat.id));
      const lines = list.map(
        (r) => `#${r.id} ${describeWhen(r.dueAt, agent.timezone, m.dateLocale)}${r.repeat === 'none' ? '' : ` (${m.repeatLabel[r.repeat]})`}: ${r.text}`,
      );
      await this.send(String(ctx.chat.id), lines.length ? m.remindersList(lines.join('\n')) : m.remindersEmpty, 'text');
    });

    bot.command(both('notes'), async (ctx) => {
      const notes = await agent.latestNotes();
      const short = (t: string) => (t.length > 120 ? `${t.slice(0, 120).replace(/\s+\S*$/, '')}…` : t).replace(/\n+/g, ' ');
      await this.send(String(ctx.chat.id), notes.length ? m.notesList(notes.map((n) => `#${n.id} ${short(n.content)}`).join('\n')) : m.notesEmpty, 'text');
    });

    bot.command(both('jobs'), async (ctx) => {
      const jobs = await agent.openJobs();
      const lines = jobs.map(
        (j) =>
          `${typeof j.id === 'number' ? `#${j.id} ` : '• '}${j.role} — ${j.company} [${m.jobStatusLabel[j.status]}]` +
          (j.nextAction ? `\n   → ${j.nextAction}${j.nextActionOn ? ` (${j.nextActionOn})` : ''}` : ''),
      );
      await this.send(String(ctx.chat.id), lines.length ? m.jobsList(lines.join('\n')) : m.jobsEmpty, 'text');
    });

    bot.command(both('weekly'), async (ctx) => {
      if (!this.options.weekly) return void (await ctx.reply(m.weeklyUnavailable));
      const chatId = String(ctx.chat.id);
      const text = await this.withTyping(ctx, () => this.options.weekly!.compose(chatId));
      await this.send(chatId, text, 'text');
    });

    bot.command(both('reset'), async (ctx) => {
      await agent.resetConversation(String(ctx.chat.id));
      await ctx.reply(m.resetDone);
    });

    bot.command(both('morning'), async (ctx) => {
      if (!this.options.briefing) return void (await ctx.reply(m.briefingUnavailable));
      const chatId = String(ctx.chat.id);
      const text = await this.withTyping(ctx, () => this.options.briefing!.compose(chatId));
      await this.send(chatId, text, decideReplyFormat(await agent.replyMode(), false));
    });

    bot.command('google', async (ctx) => {
      const google = this.options.google;
      if (!google) return void (await ctx.reply(m.googleNotConfigured));
      if (await google.isConnected()) return void (await ctx.reply(m.googleAlreadyConnected));
      await ctx.reply(m.googleLoginLink(google.startAuth()), { link_preview_options: { is_disabled: true } });
    });

    bot.command(both('disconnect'), async (ctx) => {
      if (!this.options.google) return void (await ctx.reply(m.googleNotConfigured));
      await this.options.google.disconnect();
      await ctx.reply(m.googleDisconnected);
    });

    bot.on('message:text', async (ctx) => {
      const chatId = String(ctx.chat.id);
      const text = ctx.message.text;
      if (this.options.google && looksLikeOAuthRedirect(text)) {
        try {
          await this.options.google.completeAuth(text.trim());
          return void (await ctx.reply(m.googleConnectedChat));
        } catch (err) {
          return void (await ctx.reply(err instanceof GoogleAuthError ? m.googleError[err.code] : m.googleConnectFailed((err as Error).message)));
        }
      }
      const reply = await this.withTyping(ctx, () => agent.respond(chatId, { text }));
      await this.send(chatId, reply.text, reply.voice ? 'voice' : decideReplyFormat(await agent.replyMode(), false));
    });

    bot.on('message:voice', async (ctx) => {
      const chatId = String(ctx.chat.id);
      const voice = ctx.message.voice;
      if ((voice.file_size ?? 0) > MAX_VOICE_BYTES) return void (await ctx.reply(m.voiceTooLong));
      const reply = await this.withTyping(ctx, async () => {
        const data = await this.download(ctx);
        return agent.respond(chatId, { audio: { mimeType: voice.mime_type ?? 'audio/ogg', data } });
      });
      await this.send(chatId, reply.text, reply.voice ? 'voice' : decideReplyFormat(await agent.replyMode(), true));
    });

    bot.catch((err) => this.options.log(`Telegram handler error: ${err.error instanceof Error ? err.error.message : String(err.error)}`));
  }

  /** Text, or a voice note with the text as caption. Falls back to text if speech fails, so a reply is never lost. */
  private async send(chatId: string, text: string, format: ReplyFormat): Promise<void> {
    if (!text) return;
    if (format === 'voice' && this.options.tts) {
      try {
        await this.bot.api.sendChatAction(chatId, 'record_voice').catch(() => {});
        const speech = await this.options.tts.synthesize(textForSpeech(text, this.lang));
        const ogg = await this.toOgg(speech.data, speech.mimeType);
        const fitsCaption = text.length <= CAPTION_LIMIT;
        await this.bot.api.sendVoice(chatId, new InputFile(ogg, 'friday.ogg'), fitsCaption ? { caption: text } : {});
        if (!fitsCaption) for (const chunk of splitMessage(text)) await this.bot.api.sendMessage(chatId, chunk);
        return;
      } catch (err) {
        this.options.log(`Voice reply failed, sending text instead: ${(err as Error).message}`);
      }
    }
    for (const chunk of splitMessage(text)) await this.bot.api.sendMessage(chatId, chunk, { link_preview_options: { is_disabled: true } });
  }

  private async download(ctx: Context): Promise<string> {
    const file = await ctx.getFile();
    const res = await fetch(`https://api.telegram.org/file/bot${this.options.token}/${file.file_path}`);
    if (!res.ok) throw new Error(`Could not download voice note (${res.status})`);
    return Buffer.from(await res.arrayBuffer()).toString('base64');
  }

  /** Keeps "typing…" visible while the agent thinks (Telegram clears it after ~5 s). */
  private async withTyping<T>(ctx: Context, work: () => Promise<T>): Promise<T> {
    const ping = () => ctx.replyWithChatAction('typing').catch(() => {});
    await ping();
    const timer = setInterval(ping, 4500);
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  }
}
