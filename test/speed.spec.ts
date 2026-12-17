import { AgentService } from '../src/agent/agent.service';
import { defineTool } from '../src/agent/tools/tool';
import { GeminiProvider } from '../src/llm/gemini.provider';
import { GoogleAccount } from '../src/integrations/google/google-account';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { SecretBox } from '../src/security/secret-box';
import { FakeLlm, text } from './fake-llm';
import { z } from 'zod';

const ok = { candidates: [{ content: { parts: [{ text: 'hi' }] } }] };

function provider(level?: 'low' | 'medium' | 'high') {
  const logs: string[] = [];
  const p = new GeminiProvider('k', { models: ['gemini-x'], retryDelayMs: 0, thinkingLevel: level, log: (m) => logs.push(m) });
  const generateContent = jest.fn();
  (p as unknown as { ai: unknown }).ai = { models: { generateContent } };
  return { p, generateContent, logs };
}
const req = { system: 's', turns: [{ role: 'user' as const, parts: [{ type: 'text' as const, text: 'hi' }] }], tools: [] };

describe('Gemini thinking level', () => {
  it('sends the configured level', async () => {
    const { p, generateContent } = provider('low');
    generateContent.mockResolvedValue(ok);
    await p.generate(req);
    expect(generateContent.mock.calls[0][0].config.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
  });

  it('sends nothing when left at the model default', async () => {
    const { p, generateContent } = provider();
    generateContent.mockResolvedValue(ok);
    await p.generate(req);
    expect(generateContent.mock.calls[0][0].config.thinkingConfig).toBeUndefined();
  });

  it('retries without the level when a model rejects it, and remembers', async () => {
    const { p, generateContent, logs } = provider('low');
    generateContent
      .mockRejectedValueOnce(Object.assign(new Error('Thinking level is not supported for this model'), { status: 400 }))
      .mockResolvedValue(ok);
    expect((await p.generate(req)).text).toBe('hi');
    await p.generate(req);
    expect(generateContent.mock.calls.map((c) => c[0].config.thinkingConfig)).toEqual([{ thinkingLevel: 'LOW' }, undefined, undefined]);
    expect(logs.join('\n')).toContain('does not accept thinking level');
  });
});

describe('parallel tool calls', () => {
  it('runs independent tools at the same time', async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = (name: string) =>
      defineTool({
        spec: { name, description: name, parameters: { type: 'object', properties: {} } },
        args: z.object({}).passthrough(),
        async run() {
          started.push(name);
          if (started.length === 2) release();
          await gate; // would deadlock if the tools ran one after another
          return { name };
        },
      });
    const llm = new FakeLlm([
      { text: '', toolCalls: [{ id: '1', name: 'a', args: {} }, { id: '2', name: 'b', args: {} }], raw: { role: 'model', parts: [] } },
      text('both done'),
    ]);
    const agent = new AgentService(llm, new InMemoryStore(), { defaultName: 'F', defaultUserTitle: 'P', timezone: 'Asia/Jakarta', historyLimit: 5, tools: [slow('a'), slow('b')] });
    expect(await agent.handle('1', { text: 'go' })).toBe('both done');
    const results = llm.requests[1].turns.at(-1)!.parts.map((p) => (p as any).name);
    expect(results).toEqual(['a', 'b']); // order kept
  });
});

describe('Google access token', () => {
  it('shares one refresh between parallel callers', async () => {
    const store = new InMemoryStore();
    const box = new SecretBox('a-long-enough-test-secret');
    await store.setSetting('google_refresh_token', box.seal('refresh'));
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify({ access_token: 'AT', expires_in: 3600 }), { status: 200 }));
    const account = new GoogleAccount({ clientId: 'c', clientSecret: 's', redirectUri: 'http://127.0.0.1/cb', fetchImpl: fetchImpl as any }, store, box);
    expect(await Promise.all([account.accessToken(), account.accessToken(), account.accessToken()])).toEqual(['AT', 'AT', 'AT']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
