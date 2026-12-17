import { GeminiProvider, toGeminiContents } from '../src/llm/gemini.provider';
import { LlmError } from '../src/llm/llm.types';

describe('toGeminiContents', () => {
  it('maps roles and parts, and replays raw model turns untouched', () => {
    const raw = { role: 'model', parts: [{ functionCall: { name: 'list_facts', args: {} }, thoughtSignature: 'sig' }] };
    const contents = toGeminiContents([
      { role: 'user', parts: [{ type: 'text', text: 'hai' }, { type: 'audio', mimeType: 'audio/ogg', data: 'AAA=' }] },
      { role: 'assistant', parts: [{ type: 'tool_call', name: 'list_facts', args: {} }], raw },
      { role: 'user', parts: [{ type: 'tool_result', id: 'c1', name: 'list_facts', result: { facts: [] } }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'Belum ada.' }] },
    ]);
    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'hai' }, { inlineData: { mimeType: 'audio/ogg', data: 'AAA=' } }] },
      raw,
      { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'list_facts', response: { facts: [] } } }] },
      { role: 'model', parts: [{ text: 'Belum ada.' }] },
    ]);
  });
});

describe('GeminiProvider.generate', () => {
  function providerReturning(impl: (req: unknown) => Promise<unknown>, models = ['gemini-flash-latest'], logs: string[] = []) {
    const provider = new GeminiProvider('test-key', { models, retryDelayMs: 0, log: (m) => logs.push(m) });
    const generateContent = jest.fn(impl);
    (provider as unknown as { ai: { models: { generateContent: typeof generateContent } } }).ai = { models: { generateContent } };
    return { provider, generateContent };
  }

  it('sends model, system prompt and tools as function declarations', async () => {
    const { provider, generateContent } = providerReturning(async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    await provider.generate({
      system: 'You are Friday',
      turns: [{ role: 'user', parts: [{ type: 'text', text: 'hai' }] }],
      tools: [{ name: 'list_facts', description: 'List', parameters: { type: 'object', properties: {} } }],
    });
    const req = generateContent.mock.calls[0][0] as { model: string; config: { systemInstruction: string; tools: unknown } };
    expect(req.model).toBe('gemini-flash-latest');
    expect(req.config.systemInstruction).toBe('You are Friday');
    expect(req.config.tools).toEqual([
      { functionDeclarations: [{ name: 'list_facts', description: 'List', parametersJsonSchema: { type: 'object', properties: {} } }] },
    ]);
  });

  it('returns text without thought parts, plus tool calls and the raw content', async () => {
    const content = {
      role: 'model',
      parts: [{ text: 'thinking...', thought: true }, { text: 'Halo ' }, { text: 'Boss' }, { functionCall: { id: 'c1', name: 'get_current_time', args: {} } }],
    };
    const { provider } = providerReturning(async () => ({
      candidates: [{ content }],
      functionCalls: [{ id: 'c1', name: 'get_current_time', args: {} }],
    }));
    const res = await provider.generate({ system: '', turns: [], tools: [] });
    expect(res.text).toBe('Halo Boss');
    expect(res.toolCalls).toEqual([{ id: 'c1', name: 'get_current_time', args: {} }]);
    expect(res.raw).toBe(content);
  });

  it('turns quota errors into a friendly LlmError', async () => {
    const { provider } = providerReturning(async () => {
      throw Object.assign(new Error('RESOURCE_EXHAUSTED'), { status: 429 });
    });
    await expect(provider.generate({ system: '', turns: [], tools: [] })).rejects.toMatchObject({
      constructor: LlmError,
      kind: 'quota',
    });
  });

  const overloaded = () => Object.assign(new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand."}}'), { status: 503 });
  const ok = (text = 'ok') => ({ candidates: [{ content: { parts: [{ text }] } }] });
  const modelsCalled = (fn: jest.Mock) => fn.mock.calls.map((c) => (c[0] as { model: string }).model);
  const req = { system: '', turns: [], tools: [] };

  /** main fails with `mainStatus` while `busy()` is true; lite always answers. */
  function sticky(busy: () => boolean, mainStatus = 503) {
    let clock = 0;
    const logs: string[] = [];
    const provider = new GeminiProvider('k', { models: ['main', 'lite'], cooldownMs: 15 * 60_000, retryDelayMs: 0, now: () => clock, log: (m) => logs.push(m) });
    const generateContent = jest.fn(async (r: { model: string }) => {
      if (r.model === 'main' && busy()) throw Object.assign(new Error(`status ${mainStatus}`), { status: mainStatus });
      return ok(`from ${r.model}`);
    });
    (provider as unknown as { ai: unknown }).ai = { models: { generateContent } };
    return { provider, generateContent, logs, advance: (ms: number) => (clock += ms) };
  }

  it('falls back at once when the main model is busy, without waiting to retry it', async () => {
    const { provider, generateContent, logs } = sticky(() => true);
    expect((await provider.generate(req)).text).toBe('from lite');
    expect(modelsCalled(generateContent)).toEqual(['main', 'lite']);
    expect(logs.join('\n')).toMatch(/main is busy; using lite for the next 15 min/);
    expect(provider.activeModel).toBe('lite');
  });

  it('remembers the model that answered and goes straight to it while the busy one cools down', async () => {
    const { provider, generateContent, advance } = sticky(() => true);
    await provider.generate(req);
    generateContent.mockClear();
    advance(5 * 60_000);
    await provider.generate(req);
    await provider.generate(req);
    expect(modelsCalled(generateContent)).toEqual(['lite', 'lite']);
  });

  it('tries the main model again after the cooldown and switches back when it recovers', async () => {
    let mainBusy = true;
    const { provider, generateContent, logs, advance } = sticky(() => mainBusy);
    await provider.generate(req);
    mainBusy = false;
    advance(16 * 60_000);
    generateContent.mockClear();
    expect((await provider.generate(req)).text).toBe('from main');
    expect(modelsCalled(generateContent)).toEqual(['main']);
    expect(logs.at(-1)).toBe('Now answering with main');
  });

  it('treats an exhausted free quota (429) the same way', async () => {
    const { provider, generateContent } = sticky(() => true, 429);
    await provider.generate(req);
    await provider.generate(req);
    expect(modelsCalled(generateContent)).toEqual(['main', 'lite', 'lite']);
  });

  it('does not fall back on a bad request', async () => {
    const { provider, generateContent } = sticky(() => true, 400);
    await expect(provider.generate(req)).rejects.toBeInstanceOf(LlmError);
    expect(modelsCalled(generateContent)).toEqual(['main']);
  });

  it('retries the last option once, then says the servers are busy', async () => {
    const { provider, generateContent } = providerReturning(async () => { throw overloaded(); }, ['main', 'lite']);
    await expect(provider.generate(req)).rejects.toMatchObject({ kind: 'busy' });
    expect(modelsCalled(generateContent)).toEqual(['main', 'lite', 'lite']);
  });

  it('with a single model, waits and retries it once', async () => {
    let calls = 0;
    const { provider, generateContent } = providerReturning(async () => (calls++ === 0 ? Promise.reject(overloaded()) : ok()), ['main']);
    await provider.generate(req);
    expect(modelsCalled(generateContent)).toEqual(['main', 'main']);
  });
});
