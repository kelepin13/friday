import { z } from 'zod';
import { CalendarProvider } from '../../integrations/google/calendar';
import { MailProvider } from '../../integrations/google/gmail';
import { WebSearch } from '../../integrations/web-search';
import { WeatherProvider } from '../../integrations/weather';
import { Messages } from '../../i18n/messages';
import { MemoryStore } from '../../memory/memory.store';
import { JobStore, localJobStore } from '../../jobs/job-store';
import { ToolSpec } from '../../llm/llm.types';

/** Per-reply flags tools can set (e.g. "send this answer as a voice note"). */
export interface TurnFlags {
  voiceReply: boolean;
}

export interface ToolContext {
  /** The chat this turn belongs to (reminders are sent back here). */
  chatId: string;
  store: MemoryStore;
  timezone: string;
  now: () => Date;
  weather?: WeatherProvider;
  /** null when Google Calendar is not configured in .env */
  calendar?: CalendarProvider | null;
  /** null when Google is not configured or Gmail is switched off */
  mail?: MailProvider | null;
  search?: WebSearch | null;
  turn?: TurnFlags;
  /** Fixed phrases in the configured language. */
  messages: Messages;
  /** Where job applications live. Default: Friday's own table. */
  jobs?: JobStore;
}

/** The job store for this turn. */
export function jobsOf(ctx: ToolContext): JobStore {
  return ctx.jobs ?? localJobStore(ctx.store);
}

export interface Tool<A extends z.ZodTypeAny = z.ZodTypeAny> {
  spec: ToolSpec;
  /** Validates what the model sent before anything runs. */
  args: A;
  /** Risky tools wait for the user's "ya" before running. */
  requiresConfirmation?: boolean;
  /** One line telling the user what will happen, shown with the confirmation question. */
  describe?(args: z.infer<A>, ctx: ToolContext): Promise<string>;
  run(args: z.infer<A>, ctx: ToolContext): Promise<Record<string, unknown>>;
}

export function defineTool<A extends z.ZodTypeAny>(tool: Tool<A>): Tool<A> {
  return tool;
}
