import { Content, GoogleGenAI, Part as GeminiPart, ThinkingLevel } from '@google/genai';
import { LlmError, LlmProvider, LlmRequest, LlmResponse, Part, Turn, WebSource } from './llm.types';

function toGeminiPart(part: Part): GeminiPart {
  switch (part.type) {
    case 'text':
      return { text: part.text };
    case 'audio':
      return { inlineData: { mimeType: part.mimeType, data: part.data } };
    case 'tool_call':
      return { functionCall: { id: part.id, name: part.name, args: part.args } };
    case 'tool_result':
      return { functionResponse: { id: part.id, name: part.name, response: part.result } };
  }
}

/** Neutral turns -> Gemini contents. Assistant turns with a raw copy are replayed as-is. */
export function toGeminiContents(turns: Turn[]): Content[] {
  return turns.map((turn) => {
    if (turn.role === 'assistant' && turn.raw) return turn.raw as Content;
    return { role: turn.role === 'assistant' ? 'model' : 'user', parts: turn.parts.map(toGeminiPart) };
  });
}

/** Overloaded or out of quota: try another model, and stop using this one for a while. */
const UNAVAILABLE = new Set([429, 500, 503, 504]);

export interface GeminiOptions {
  /** In order of preference: the main model, then fallbacks. */
  models: string[];
  log?: (msg: string) => void;
  /** How long a failing model is skipped before Friday tries it again. */
  cooldownMs?: number;
  /** Pause before retrying when no other model is left to try. */
  retryDelayMs?: number;
  now?: () => number;
  /**
   * How much the model "thinks" before answering (Gemini 3 thinking levels). Lower is faster.
   * Undefined = the model's default. Models that reject a level are retried without it.
   */
  thinkingLevel?: 'low' | 'medium' | 'high';
}

/**
 * Gemini with a sticky fallback: when a model is overloaded (503) or out of quota (429), it is
 * skipped for `cooldownMs`, so the next messages go straight to the model that last answered
 * instead of waiting on the busy one again. After the cooldown the preferred model is tried first again.
 */
export class GeminiProvider implements LlmProvider {
  private readonly ai: GoogleGenAI;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private readonly cooldownUntil = new Map<string, number>();
  private lastWorking: string | null = null;
  /** Models that rejected the thinking level (e.g. older 2.5 models): called without it. */
  private readonly noThinkingLevel = new Set<string>();

  constructor(
    apiKey: string,
    private readonly options: GeminiOptions,
  ) {
    this.ai = new GoogleGenAI({ apiKey });
    this.log = options.log ?? (() => {});
    this.now = options.now ?? Date.now;
  }

  /** The model that answered most recently (null before the first answer). */
  get activeModel(): string | null {
    return this.lastWorking;
  }

  /** Healthy models in preference order, then the ones cooling down (as a last resort). */
  private order(): string[] {
    const now = this.now();
    const cooling = (m: string) => (this.cooldownUntil.get(m) ?? 0) > now;
    return [...this.options.models.filter((m) => !cooling(m)), ...this.options.models.filter(cooling)];
  }

  async generate(request: LlmRequest): Promise<LlmResponse> {
    const { cooldownMs = 15 * 60_000, retryDelayMs = 1500 } = this.options;
    const models = this.order();
    let lastError: unknown;

    for (const [i, model] of models.entries()) {
      const isLast = i === models.length - 1;
      // Only wait and retry the same model when there is nothing else to fall back to.
      for (let attempt = 1; attempt <= (isLast ? 2 : 1); attempt++) {
        try {
          const response = await this.call(model, request);
          this.cooldownUntil.delete(model);
          if (this.lastWorking !== model) {
            if (this.lastWorking) this.log(`Now answering with ${model}`);
            this.lastWorking = model;
          }
          return response;
        } catch (err) {
          lastError = err;
          const status = statusOf(err);
          this.log(`Gemini ${model} failed (${status ?? 'no status'}): ${messageOf(err).slice(0, 200)}`);
          if (status === undefined || !UNAVAILABLE.has(status)) throw toLlmError(err);
          if (!this.cooldownUntil.has(model) || (this.cooldownUntil.get(model) ?? 0) <= this.now()) {
            this.cooldownUntil.set(model, this.now() + cooldownMs);
            if (!isLast) this.log(`${model} is busy; using ${models[i + 1]} for the next ${Math.round(cooldownMs / 60_000)} min`);
          }
          if (isLast && attempt === 1) await new Promise((r) => setTimeout(r, retryDelayMs));
        }
      }
    }
    throw toLlmError(lastError);
  }

  private async call(model: string, { system, turns, tools, webSearch }: LlmRequest): Promise<LlmResponse> {
    const level = this.options.thinkingLevel && !this.noThinkingLevel.has(model) ? this.options.thinkingLevel : undefined;
    const request = (withLevel: boolean) =>
      this.ai.models.generateContent({
        model,
        contents: toGeminiContents(turns),
        config: {
          systemInstruction: system,
          temperature: webSearch ? 0.2 : 0.6,
          ...(withLevel && level ? { thinkingConfig: { thinkingLevel: level.toUpperCase() as ThinkingLevel } } : {}),
          tools: webSearch
            ? [{ googleSearch: {} }]
            : tools.length
              ? [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }]
              : undefined,
        },
      });
    let response;
    try {
      response = await request(true);
    } catch (err) {
      // A model that doesn't support this thinking level answers 400: remember that and ask again without it.
      if (!level || statusOf(err) !== 400 || !/think/i.test(messageOf(err))) throw err;
      this.noThinkingLevel.add(model);
      this.log(`${model} does not accept thinking level "${level}"; using its default`);
      response = await request(false);
    }
    const toolCalls = (response.functionCalls ?? [])
      .filter((c) => c.name)
      .map((c) => ({ id: c.id, name: c.name as string, args: c.args ?? {} }));
    const text = (response.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();
    const sources: WebSource[] = [];
    for (const chunk of response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []) {
      const url = chunk.web?.uri;
      if (url && !sources.some((s) => s.url === url)) sources.push({ title: chunk.web?.title ?? url, url });
    }
    return { text, toolCalls, raw: response.candidates?.[0]?.content, ...(webSearch ? { sources } : {}) };
  }
}

function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown })?.status;
  return typeof status === 'number' ? status : undefined;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toLlmError(err: unknown): LlmError {
  const message = messageOf(err);
  const status = statusOf(err);
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(message)) return new LlmError(message, 'quota');
  if (status === 503 || status === 500 || status === 504) return new LlmError(message, 'busy');
  if ((status === 400 || status === 403) && /API.?key/i.test(message)) return new LlmError(message, 'key');
  if (status === 404) return new LlmError(message, 'model');
  return new LlmError(message, 'unknown');
}
