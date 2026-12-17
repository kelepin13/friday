import { LlmProvider, LlmRequest, LlmResponse } from '../src/llm/llm.types';

/** Replays scripted responses and records every request it was sent. */
export class FakeLlm implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  constructor(private readonly script: Array<LlmResponse | Error>) {}

  async generate(request: LlmRequest): Promise<LlmResponse> {
    // Snapshot: the agent keeps mutating its turns array.
    this.requests.push(JSON.parse(JSON.stringify(request)));
    const next = this.script.shift();
    if (!next) throw new Error('FakeLlm: no scripted response left');
    if (next instanceof Error) throw next;
    return next;
  }
}

export const text = (t: string): LlmResponse => ({ text: t, toolCalls: [] });
export const call = (name: string, args: Record<string, unknown> = {}, id = `call-${name}`): LlmResponse => ({
  text: '',
  toolCalls: [{ id, name, args }],
  raw: { role: 'model', parts: [{ functionCall: { id, name, args }, thoughtSignature: 'sig-123' }] },
});
