import { CalendarProvider } from '../integrations/google/calendar';
import { MailProvider } from '../integrations/google/gmail';
import { WebSearch } from '../integrations/web-search';
import { WeatherProvider } from '../integrations/weather';
import { Lang, Messages, messagesFor } from '../i18n/messages';
import { LlmError, LlmProvider, Part, Turn } from '../llm/llm.types';
import { MemoryStore } from '../memory/memory.store';
import { JobStore, localJobStore } from '../jobs/job-store';
import { buildSystemPrompt } from './persona';
import { SETTING_NAME, SETTING_REPLY_MODE, SETTING_USER_TITLE } from './settings';
import { Tool, ToolContext, TurnFlags } from './tools/tool';

export interface AgentOptions {
  defaultName: string;
  defaultUserTitle: string;
  timezone: string;
  historyLimit: number;
  tools: Tool[];
  now?: () => Date;
  maxSteps?: number;
  weather?: WeatherProvider;
  calendar?: CalendarProvider | null;
  mail?: MailProvider | null;
  search?: WebSearch | null;
  /** Language of fixed phrases and the persona's reply rule. Default: English. */
  language?: Lang;
  /** Where job applications live. Default: Friday's own table. */
  jobs?: JobStore;
}

/** How Friday answers: same medium as you (voice note in, voice note out), always voice, or always text. */
export type ReplyMode = 'auto' | 'voice' | 'text';

export interface AgentInput {
  text?: string;
  audio?: { mimeType: string; data: string };
}

// Both languages are accepted whatever LANGUAGE is set to.
const YES = /^\s*(ya|iya|iyaa|y|yes|yep|yeah|sure|ok|oke|okay|go ahead|do it|lanjut|gas|boleh|setuju)\b/i;
const NO = /^\s*(tidak|tdk|gak|nggak|enggak|no|nope|n|batal|cancel|stop|don'?t|jangan)\b/i;

export { SETTING_NAME, SETTING_REPLY_MODE, SETTING_USER_TITLE };

export interface AgentReply {
  text: string;
  /** The model asked for this reply to be spoken (reply_with_voice). */
  voice: boolean;
}

/**
 * The brain loop: build the prompt, let the model call tools until it answers,
 * and hold risky tool calls until the user confirms.
 */
export class AgentService {
  private readonly tools: Map<string, Tool>;
  private readonly now: () => Date;
  private readonly maxSteps: number;
  readonly messages: Messages;
  readonly language: Lang;

  constructor(
    private readonly llm: LlmProvider,
    private readonly store: MemoryStore,
    private readonly options: AgentOptions,
  ) {
    this.tools = new Map(options.tools.map((t) => [t.spec.name, t]));
    this.now = options.now ?? (() => new Date());
    this.maxSteps = options.maxSteps ?? 6;
    this.language = options.language ?? 'en';
    this.messages = messagesFor(this.language);
  }

  async persona(): Promise<{ name: string; userTitle: string }> {
    const [name, userTitle] = await Promise.all([this.store.getSetting(SETTING_NAME), this.store.getSetting(SETTING_USER_TITLE)]);
    return { name: name ?? this.options.defaultName, userTitle: userTitle ?? this.options.defaultUserTitle };
  }

  async rename(name: string): Promise<void> {
    await this.store.setSetting(SETTING_NAME, name);
  }

  async setUserTitle(title: string): Promise<void> {
    await this.store.setSetting(SETTING_USER_TITLE, title);
  }

  async replyMode(): Promise<ReplyMode> {
    const mode = await this.store.getSetting(SETTING_REPLY_MODE);
    return mode === 'voice' || mode === 'text' ? mode : 'auto';
  }

  async setReplyMode(mode: ReplyMode): Promise<void> {
    await this.store.setSetting(SETTING_REPLY_MODE, mode);
  }

  /**
   * One-off writing task in Friday's voice (e.g. the morning briefing), with no tools.
   * The result is added to the chat history so follow-up questions have context.
   * Returns null if the model is unavailable, so callers can fall back to a template.
   */
  async compose(chatId: string, instruction: string): Promise<string | null> {
    const { name, userTitle } = await this.persona();
    const facts = await this.store.listFacts();
    const system = buildSystemPrompt({ name, userTitle, facts, now: this.now(), timezone: this.options.timezone, lang: this.language });
    try {
      const response = await this.llm.generate({ system, turns: [{ role: 'user', parts: [{ type: 'text', text: instruction }] }], tools: [] });
      if (!response.text) return null;
      await this.store.addMessage(chatId, 'assistant', response.text);
      return response.text;
    } catch (err) {
      if (err instanceof LlmError) return null;
      throw err;
    }
  }

  async facts() {
    return this.store.listFacts();
  }

  get timezone(): string {
    return this.options.timezone;
  }

  async reminders(chatId: string) {
    return this.store.listReminders(chatId);
  }

  async latestNotes(limit = 10) {
    return this.store.searchNotes('', limit);
  }

  /** The job store in use (Friday's table or the Job Hunt API). */
  get jobs(): JobStore {
    return this.options.jobs ?? localJobStore(this.store);
  }

  async openJobs() {
    return this.jobs.listJobs({ openOnly: true });
  }

  async resetConversation(chatId: string): Promise<void> {
    await Promise.all([this.store.clearMessages(chatId), this.store.clearPending(chatId)]);
  }

  async handle(chatId: string, input: AgentInput): Promise<string> {
    return (await this.respond(chatId, input)).text;
  }

  /** Like handle(), plus whether the model asked to speak this reply. */
  async respond(chatId: string, input: AgentInput): Promise<AgentReply> {
    const userText = input.text?.trim() ?? '';
    const historyText = input.audio ? this.messages.voicePlaceholder : userText;
    if (!input.audio && !userText) return { text: '', voice: false };

    const confirmed = await this.resolvePending(chatId, userText, Boolean(input.audio));
    if (confirmed !== null) {
      await this.remember(chatId, historyText, confirmed);
      return { text: confirmed, voice: false };
    }

    const turn: TurnFlags = { voiceReply: false };
    try {
      const reply = await this.runLoop(chatId, input, userText, turn);
      await this.remember(chatId, historyText, reply);
      return { text: reply, voice: turn.voiceReply };
    } catch (err) {
      if (err instanceof LlmError) return { text: this.messages.llmError[err.kind], voice: false };
      throw err;
    }
  }

  /** Returns a reply when the message answered a pending confirmation, otherwise null. */
  private async resolvePending(chatId: string, text: string, isVoice: boolean): Promise<string | null> {
    const pending = await this.store.getPending(chatId);
    if (!pending) return null;
    await this.store.clearPending(chatId);
    const { userTitle } = await this.persona();

    if (!isVoice && NO.test(text)) return this.messages.cancelled(userTitle);
    if (isVoice || !YES.test(text)) return null; // something else: treat it as a new request

    const tool = this.tools.get(pending.tool);
    const args = tool?.args.safeParse(pending.args);
    if (!tool || !args?.success) return this.messages.actionGone;
    try {
      const result = await tool.run(args.data, this.context(chatId));
      return describeConfirmedResult(pending.tool, result, userTitle, this.messages);
    } catch (err) {
      return this.messages.actionFailed((err as Error).message);
    }
  }

  private async runLoop(chatId: string, input: AgentInput, userText: string, turn: TurnFlags): Promise<string> {
    const { name, userTitle } = await this.persona();
    const [history, facts] = await Promise.all([
      this.store.recentMessages(chatId, this.options.historyLimit),
      this.store.listFacts(),
    ]);
    const system = buildSystemPrompt({ name, userTitle, facts, now: this.now(), timezone: this.options.timezone, lang: this.language });

    const userParts: Part[] = input.audio
      ? [
          { type: 'audio', mimeType: input.audio.mimeType, data: input.audio.data },
          { type: 'text', text: this.messages.voiceNotePrompt },
        ]
      : [{ type: 'text', text: userText }];

    const turns: Turn[] = [
      ...history.map((m): Turn => ({ role: m.role, parts: [{ type: 'text', text: m.content }] })),
      { role: 'user', parts: userParts },
    ];
    const specs = [...this.tools.values()].map((t) => t.spec);

    for (let step = 0; step < this.maxSteps; step++) {
      const response = await this.llm.generate({ system, turns, tools: specs });
      if (response.toolCalls.length === 0) {
        return response.text || '…';
      }

      turns.push({
        role: 'assistant',
        raw: response.raw,
        parts: response.toolCalls.map((c) => ({ type: 'tool_call', id: c.id, name: c.name, args: c.args })),
      });

      const results: Part[] = [];
      // Independent lookups (weather + calendar + email…) run at the same time, unless one needs a "yes" first.
      const needsConfirmation = response.toolCalls.some((c) => this.tools.get(c.name)?.requiresConfirmation);
      if (!needsConfirmation && response.toolCalls.length > 1) {
        results.push(...(await Promise.all(response.toolCalls.map((call) => this.runCall(chatId, call, turn)))));
        turns.push({ role: 'user', parts: results });
        continue;
      }
      for (const call of response.toolCalls) {
        const tool = this.tools.get(call.name);
        if (!tool) {
          results.push({ type: 'tool_result', id: call.id, name: call.name, result: { error: `Unknown tool ${call.name}` } });
          continue;
        }
        const args = tool.args.safeParse(call.args);
        if (!args.success) {
          results.push({ type: 'tool_result', id: call.id, name: call.name, result: { error: `Invalid arguments: ${args.error.message}` } });
          continue;
        }
        if (tool.requiresConfirmation) {
          await this.store.setPending(chatId, { tool: call.name, args: args.data });
          const what = tool.describe ? await tool.describe(args.data, this.context(chatId, turn)) : call.name;
          return this.messages.confirmQuestion(what, userTitle);
        }
        try {
          results.push({ type: 'tool_result', id: call.id, name: call.name, result: await tool.run(args.data, this.context(chatId, turn)) });
        } catch (err) {
          results.push({ type: 'tool_result', id: call.id, name: call.name, result: { error: (err as Error).message } });
        }
      }
      turns.push({ role: 'user', parts: results });
    }
    return this.messages.tooManySteps;
  }

  /** Validates and runs one tool call; errors go back to the model as the tool's result. */
  private async runCall(chatId: string, call: { id?: string; name: string; args: Record<string, unknown> }, turn: TurnFlags): Promise<Part> {
    const tool = this.tools.get(call.name);
    if (!tool) return { type: 'tool_result', id: call.id, name: call.name, result: { error: `Unknown tool ${call.name}` } };
    const args = tool.args.safeParse(call.args);
    if (!args.success) return { type: 'tool_result', id: call.id, name: call.name, result: { error: `Invalid arguments: ${args.error.message}` } };
    try {
      return { type: 'tool_result', id: call.id, name: call.name, result: await tool.run(args.data, this.context(chatId, turn)) };
    } catch (err) {
      return { type: 'tool_result', id: call.id, name: call.name, result: { error: (err as Error).message } };
    }
  }

  private context(chatId: string, turn?: TurnFlags): ToolContext {
    return {
      chatId,
      turn,
      messages: this.messages,
      store: this.store,
      timezone: this.options.timezone,
      now: this.now,
      weather: this.options.weather,
      calendar: this.options.calendar,
      mail: this.options.mail,
      search: this.options.search,
      jobs: this.jobs,
    };
  }

  private async remember(chatId: string, userText: string, reply: string): Promise<void> {
    await this.store.addMessage(chatId, 'user', userText);
    await this.store.addMessage(chatId, 'assistant', reply);
  }
}

function describeConfirmedResult(tool: string, result: Record<string, unknown>, userTitle: string, m: Messages): string {
  if (typeof result.error === 'string') return m.actionFailed(result.error);
  if (tool === 'forget_fact') return result.deleted ? m.forgotten(userTitle) : m.factNotFound(result.id);
  if (tool === 'create_calendar_event') {
    return m.eventCreated(String(result.title), String(result.when), (result.link as string | null) ?? null, (result.meet_link as string | null) ?? null);
  }
  if (result.found === false) return m.itemNotFound(result.id);
  return m.done(userTitle);
}
