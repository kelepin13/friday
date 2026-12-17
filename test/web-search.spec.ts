import { AgentService } from '../src/agent/agent.service';
import { MAIL_TOOLS, WEB_TOOLS } from '../src/agent/tools/web.tools';
import { GoogleAuthError } from '../src/integrations/google/google-account';
import { MailProvider } from '../src/integrations/google/gmail';
import { GroundedSearch } from '../src/integrations/web-search';
import { GeminiProvider } from '../src/llm/gemini.provider';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { call, FakeLlm, text } from './fake-llm';

describe('GroundedSearch', () => {
  it('asks the model with web search on and no function tools, and keeps up to 5 sources', async () => {
    const llm = new FakeLlm([
      { text: 'The JLPT is held in July and December.', toolCalls: [], sources: Array.from({ length: 7 }, (_, i) => ({ title: `s${i}`, url: `https://s${i}.example` })) },
    ]);
    const res = await new GroundedSearch(llm, () => new Date('2026-11-06T02:00:00Z')).search('When is the next JLPT?');
    expect(llm.requests[0]).toMatchObject({ webSearch: true, tools: [] });
    expect(llm.requests[0].system).toContain('Today is 2026-11-06');
    expect(res.answer).toBe('The JLPT is held in July and December.');
    expect(res.sources).toHaveLength(5);
  });
});

describe('Gemini web search request', () => {
  it('sends the googleSearch tool instead of function declarations and reads grounding sources', async () => {
    const provider = new GeminiProvider('k', { models: ['m'], retryDelayMs: 0 });
    const generateContent = jest.fn(async () => ({
      candidates: [
        {
          content: { parts: [{ text: 'Answer' }] },
          groundingMetadata: { groundingChunks: [{ web: { uri: 'https://a', title: 'a.com' } }, { web: { uri: 'https://a', title: 'a.com' } }, { web: { uri: 'https://b' } }] },
        },
      ],
    }));
    (provider as unknown as { ai: unknown }).ai = { models: { generateContent } };
    const res = await provider.generate({
      system: 's',
      turns: [{ role: 'user', parts: [{ type: 'text', text: 'q' }] }],
      tools: [{ name: 'x', description: 'x', parameters: {} }],
      webSearch: true,
    });
    expect((generateContent.mock.calls[0] as unknown as [{ config: { tools: unknown } }])[0].config.tools).toEqual([{ googleSearch: {} }]);
    expect(res.sources).toEqual([{ title: 'a.com', url: 'https://a' }, { title: 'https://b', url: 'https://b' }]);
  });
});

describe('web_search and Gmail tools', () => {
  const mail: MailProvider = {
    isReady: async () => true,
    search: async (q, max) => ({ estimatedTotal: 1, messages: [{ id: 'm1', from: 'a@b.c', subject: `q=${q} max=${max}`, date: '', snippet: '', unread: true }] }),
    read: async () => {
      throw new GoogleAuthError('no_gmail_scope');
    },
  };

  function setup(script: ConstructorParameters<typeof FakeLlm>[0], search: ConstructorParameters<typeof GroundedSearch>[0] | null) {
    const llm = new FakeLlm(script);
    const agent = new AgentService(llm, new InMemoryStore(), {
      defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20,
      tools: [...MAIL_TOOLS, ...WEB_TOOLS], mail, search: search ? new GroundedSearch(search) : null,
    });
    const lastResult = (i: number) => (llm.requests[i].turns.at(-1)!.parts[0] as { result: Record<string, any> }).result;
    return { llm, agent, lastResult };
  }

  it('returns the grounded answer and its sources to the main model', async () => {
    const searcher = new FakeLlm([{ text: 'Rp 16.000', toolCalls: [], sources: [{ title: 'bi.go.id', url: 'https://bi.go.id' }] }]);
    const { agent, lastResult } = setup([call('web_search', { question: 'USD to IDR today' }), text('About Rp 16.000 (bi.go.id).')], searcher);
    expect(await agent.handle('111', { text: 'dollar rate?' })).toBe('About Rp 16.000 (bi.go.id).');
    expect(lastResult(1)).toEqual({ answer: 'Rp 16.000', sources: [{ title: 'bi.go.id', url: 'https://bi.go.id' }] });
  });

  it('says so when web search is switched off', async () => {
    const { agent, lastResult } = setup([call('web_search', { question: 'news' }), text('Search is off.')], null);
    await agent.handle('111', { text: 'news?' });
    expect(lastResult(1)).toEqual({ error: 'Web search is switched off.' });
  });

  it('defaults to unread primary mail and passes Google errors through in plain words', async () => {
    const { agent, lastResult } = setup([call('get_emails'), text('.'), call('read_email', { id: 'm1' }), text('.')], null);
    await agent.handle('111', { text: 'any email?' });
    expect(lastResult(1).emails[0].subject).toBe('q=is:unread category:primary newer_than:2d max=8');
    await agent.handle('111', { text: 'open it' });
    expect(lastResult(3).error).toMatch(/Gmail access wasn't granted/);
  });
});
