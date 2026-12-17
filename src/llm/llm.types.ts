/** Provider-neutral conversation types. Gemini today; Claude or OpenAI can implement the same interface. */
export type Part =
  | { type: 'text'; text: string }
  | { type: 'audio'; mimeType: string; data: string /* base64 */ }
  | { type: 'tool_call'; id?: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id?: string; name: string; result: Record<string, unknown> };

export interface Turn {
  role: 'user' | 'assistant';
  parts: Part[];
  /**
   * The provider's own copy of an assistant turn. Gemini attaches "thought signatures"
   * to tool calls that must be sent back unchanged, so tool loops replay this verbatim.
   */
  raw?: unknown;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments object. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface WebSource {
  title: string;
  url: string;
}

export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
  raw?: unknown;
  /** Pages the answer was grounded on (only for webSearch requests). */
  sources?: WebSource[];
}

export interface LlmRequest {
  system: string;
  turns: Turn[];
  tools: ToolSpec[];
  /** Let the model search the web (Gemini: Google Search grounding). Function tools are ignored. */
  webSearch?: boolean;
}

export interface LlmProvider {
  generate(request: LlmRequest): Promise<LlmResponse>;
}

import type { LlmErrorKind } from '../i18n/messages';

/** Provider failures the user should hear about in plain words; `kind` picks the message. */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: LlmErrorKind,
  ) {
    super(message);
  }
}

export const LLM_PROVIDER = Symbol('LLM_PROVIDER');
