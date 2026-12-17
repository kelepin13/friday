import { AgentService } from '../src/agent/agent.service';
import { CORE_TOOLS } from '../src/agent/tools/core.tools';
import { DAY_TOOLS } from '../src/agent/tools/day.tools';
import { VOICE_TOOLS } from '../src/agent/tools/voice.tools';
import { LlmError } from '../src/llm/llm.types';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { call, FakeLlm, text } from './fake-llm';

/** The result of the tool call the model sees in its latest turn. */
function lastToolResult(llm: FakeLlm, request = 1): Record<string, any> {
  const part = llm.requests[request].turns.at(-1)!.parts[0];
  if (part.type !== 'tool_result') throw new Error('expected a tool result');
  return part.result;
}

const NOW = new Date('2026-11-04T03:00:00Z'); // 10:00 WIB

function setup(script: ConstructorParameters<typeof FakeLlm>[0]) {
  const llm = new FakeLlm(script);
  const store = new InMemoryStore();
  const agent = new AgentService(llm, store, {
    defaultName: 'Friday',
    defaultUserTitle: 'Boss',
    timezone: 'Asia/Jakarta',
    historyLimit: 20,
    tools: CORE_TOOLS,
    now: () => NOW,
  });
  return { llm, store, agent };
}

describe('AgentService', () => {
  it('answers in persona and remembers the exchange', async () => {
    const { llm, store, agent } = setup([text('Selamat pagi, Boss.')]);

    expect(await agent.handle('chat1', { text: 'pagi' })).toBe('Selamat pagi, Boss.');

    const { system, tools } = llm.requests[0];
    expect(system).toContain('You are Friday');
    expect(system).toContain('Address them as "Boss"');
    expect(system).toContain('2026'); // today's date is in the prompt
    expect(tools.map((t) => t.name)).toEqual(['get_current_time', 'remember_fact', 'list_facts', 'forget_fact']);
    expect(await store.recentMessages('chat1', 10)).toEqual([
      { role: 'user', content: 'pagi' },
      { role: 'assistant', content: 'Selamat pagi, Boss.' },
    ]);
  });

  it('sends earlier messages as history on the next turn', async () => {
    const { llm, agent } = setup([text('Halo.'), text('Kamu tadi bilang halo.')]);
    await agent.handle('chat1', { text: 'halo' });
    await agent.handle('chat1', { text: 'tadi aku bilang apa?' });

    const turns = llm.requests[1].turns;
    expect(turns.map((t) => [t.role, (t.parts[0] as { text: string }).text])).toEqual([
      ['user', 'halo'],
      ['assistant', 'Halo.'],
      ['user', 'tadi aku bilang apa?'],
    ]);
  });

  it('runs a tool, returns the result to the model, and replays the raw model turn', async () => {
    const { llm, store, agent } = setup([call('remember_fact', { fact: 'Pin suka kopi hitam' }), text('Dicatat, Boss.')]);

    expect(await agent.handle('chat1', { text: 'ingat ya aku suka kopi hitam' })).toBe('Dicatat, Boss.');
    expect(await store.listFacts()).toEqual([{ id: 1, content: 'Pin suka kopi hitam' }]);

    const second = llm.requests[1].turns;
    const modelTurn = second[second.length - 2];
    expect(modelTurn.role).toBe('assistant');
    expect(JSON.stringify(modelTurn.raw)).toContain('sig-123'); // thought signature preserved
    expect(second[second.length - 1].parts[0]).toEqual({
      type: 'tool_result',
      id: 'call-remember_fact',
      name: 'remember_fact',
      result: { saved: true, id: 1 },
    });
    // Only the visible text goes into long-term history, not tool chatter.
    expect((await store.recentMessages('chat1', 10)).map((m) => m.content)).toEqual(['ingat ya aku suka kopi hitam', 'Dicatat, Boss.']);
  });

  it('puts saved facts into the system prompt', async () => {
    const { llm, store, agent } = setup([text('ok')]);
    await store.addFact('Lebih suka jawaban singkat');
    await agent.handle('chat1', { text: 'hai' });
    expect(llm.requests[0].system).toContain('(#1) Lebih suka jawaban singkat');
  });

  it('gives the current time from the tool in the configured timezone', async () => {
    const { llm, agent } = setup([call('get_current_time'), text('Jam 10.00, Boss.')]);
    await agent.handle('chat1', { text: 'jam berapa?' });
    const result = lastToolResult(llm);
    expect(result.iso).toBe('2026-11-04T03:00:00.000Z');
    expect(result.local).toMatch(/10[.:]00/);
  });

  describe('confirmation gate', () => {
    async function askToForget() {
      const ctx = setup([call('forget_fact', { id: 1 })]);
      await ctx.store.addFact('Kerja di GMF');
      const reply = await ctx.agent.handle('chat1', { text: 'lupakan fakta nomor 1' });
      return { ...ctx, reply };
    }

    it('asks before a risky tool runs and does not run it yet', async () => {
      const { reply, store } = await askToForget();
      expect(reply).toBe('Forget memory #1: "Kerja di GMF". Shall I go ahead, Boss? Reply "yes" or "no".');
      expect(await store.listFacts()).toHaveLength(1);
      expect(await store.getPending('chat1')).toEqual({ tool: 'forget_fact', args: { id: 1 } });
    });

    it('runs the action on "ya"', async () => {
      const { agent, store, llm } = await askToForget();
      expect(await agent.handle('chat1', { text: 'Yes, delete it' })).toBe('Forgotten, Boss.');
      expect(await store.listFacts()).toEqual([]);
      expect(await store.getPending('chat1')).toBeNull();
      expect(llm.requests).toHaveLength(1); // the confirmation itself needs no model call
    });

    it('cancels on "tidak"', async () => {
      const { agent, store } = await askToForget();
      expect(await agent.handle('chat1', { text: 'no, keep it' })).toBe('Very well, Boss. Cancelled.');
      expect(await store.listFacts()).toHaveLength(1);
      expect(await store.getPending('chat1')).toBeNull();
    });

    it('drops the pending action when the user moves on to something else', async () => {
      const ctx = setup([call('forget_fact', { id: 1 }), text('Cuaca cerah.')]);
      await ctx.store.addFact('Kerja di GMF');
      await ctx.agent.handle('chat1', { text: 'lupakan #1' });
      expect(await ctx.agent.handle('chat1', { text: 'cuaca hari ini?' })).toBe('Cuaca cerah.');
      expect(await ctx.store.getPending('chat1')).toBeNull();
      expect(await ctx.store.listFacts()).toHaveLength(1);
    });

    it('keeps the pending action per chat', async () => {
      const { agent, store } = await askToForget();
      await store.addMessage('chat2', 'user', 'x');
      expect(await store.getPending('chat2')).toBeNull();
      expect(await agent.handle('chat1', { text: 'oke' })).toBe('Forgotten, Boss.'); // Indonesian yes works too
    });
  });

  it('reports invalid tool arguments back to the model instead of crashing', async () => {
    const { llm, store, agent } = setup([call('remember_fact', { fact: '' }), text('Faktanya kosong, Boss.')]);
    expect(await agent.handle('chat1', { text: 'ingat ini' })).toBe('Faktanya kosong, Boss.');
    expect(lastToolResult(llm).error).toMatch(/Invalid arguments/);
    expect(await store.listFacts()).toEqual([]);
  });

  it('tells the model about unknown tools', async () => {
    const { llm, agent } = setup([call('send_email', { to: 'x' }), text('Saya belum bisa kirim email.')]);
    await agent.handle('chat1', { text: 'kirim email' });
    expect(lastToolResult(llm).error).toBe('Unknown tool send_email');
  });

  it('stops after the step limit', async () => {
    const { agent } = setup(Array.from({ length: 6 }, () => call('list_facts')));
    expect(await agent.handle('chat1', { text: 'loop' })).toMatch(/too much to finish in one go/);
  });

  it('turns provider errors into a plain message and saves nothing', async () => {
    const { agent, store } = setup([new LlmError('429', 'quota')]);
    expect(await agent.handle('chat1', { text: 'halo' })).toBe("Gemini's free quota is used up for now. Try again in a little while.");
    expect(await store.recentMessages('chat1', 10)).toEqual([]);
  });

  it('sends voice notes as audio and stores a placeholder in history', async () => {
    const { llm, store, agent } = setup([text('Siap, sudah saya dengar.')]);
    await agent.handle('chat1', { audio: { mimeType: 'audio/ogg', data: 'T2dnUw==' } });
    expect(llm.requests[0].turns[0].parts[0]).toEqual({ type: 'audio', mimeType: 'audio/ogg', data: 'T2dnUw==' });
    expect((await store.recentMessages('chat1', 10))[0]).toEqual({ role: 'user', content: '[voice message]' });
  });

  it('uses the new name and form of address after /nama and /panggil', async () => {
    const { llm, agent } = setup([text('ok')]);
    await agent.rename('Edith');
    await agent.setUserTitle('Pin');
    expect(await agent.persona()).toEqual({ name: 'Edith', userTitle: 'Pin' });
    await agent.handle('chat1', { text: 'hai' });
    expect(llm.requests[0].system).toContain('You are Edith');
    expect(llm.requests[0].system).toContain('Address them as "Pin"');
  });

  it('ignores empty messages', async () => {
    const { llm, agent } = setup([]);
    expect(await agent.handle('chat1', { text: '   ' })).toBe('');
    expect(llm.requests).toHaveLength(0);
  });

  it('starts in auto reply mode and remembers a change', async () => {
    const { agent } = setup([]);
    expect(await agent.replyMode()).toBe('auto');
    await agent.setReplyMode('voice');
    expect(await agent.replyMode()).toBe('voice');
  });

  it('answers weather and calendar questions through the day tools', async () => {
    const llm = new FakeLlm([call('get_weather', { day: 'tomorrow' }), call('get_calendar_events', {}), text('Besok cerah; kalender belum diatur.')]);
    const store = new InMemoryStore();
    const forecasts: number[] = [];
    const agent = new AgentService(llm, store, {
      defaultName: 'Friday', defaultUserTitle: 'Boss', timezone: 'Asia/Jakarta', historyLimit: 20,
      tools: [...CORE_TOOLS, ...DAY_TOOLS], now: () => NOW,
      weather: { forecast: async (d) => { forecasts.push(d); return { place: 'Tangsel', date: '2026-11-05', description: 'cerah', tempMin: 25, tempMax: 33, rainChance: 10, rainyHours: [] }; } },
      calendar: null,
    });
    await agent.handle('chat1', { text: 'besok cuacanya gimana, ada jadwal?' });
    expect(forecasts).toEqual([1]);
    expect(lastToolResult(llm, 1)).toMatchObject({ description: 'cerah', tempMax: 33 });
    expect(lastToolResult(llm, 2)).toEqual({ error: 'Google Calendar is not set up in .env.' });
  });

  it('compose() writes in persona with no tools and records the result', async () => {
    const { llm, store, agent } = setup([text('Selamat pagi, Boss.')]);
    expect(await agent.compose('chat1', 'Tulis ringkasan pagi')).toBe('Selamat pagi, Boss.');
    expect(llm.requests[0].tools).toEqual([]);
    expect(llm.requests[0].system).toContain('You are Friday');
    expect(await store.recentMessages('chat1', 5)).toEqual([{ role: 'assistant', content: 'Selamat pagi, Boss.' }]);
  });

  it('knows it can speak, and reply_with_voice marks just this reply as voice', async () => {
    const llm = new FakeLlm([call('reply_with_voice'), text('Ini jawaban bersuara, Boss.'), text('Ini teks biasa.')]);
    const agent = new AgentService(llm, new InMemoryStore(), {
      defaultName: 'Friday', defaultUserTitle: 'Boss', timezone: 'Asia/Jakarta', historyLimit: 20, tools: [...CORE_TOOLS, ...VOICE_TOOLS], now: () => NOW,
    });
    expect(await agent.respond('chat1', { text: 'jawab pakai voice note' })).toEqual({ text: 'Ini jawaban bersuara, Boss.', voice: true });
    expect(llm.requests[0].system).toContain('Never say you cannot send voice notes');
    expect(llm.requests[0].tools.map((t) => t.name)).toContain('reply_with_voice');
    expect(await agent.respond('chat1', { text: 'lanjut' })).toEqual({ text: 'Ini teks biasa.', voice: false }); // one reply only
  });

  it('set_reply_mode changes the default from chat', async () => {
    const llm = new FakeLlm([call('set_reply_mode', { mode: 'voice' }), text('Mulai sekarang saya bicara, Boss.')]);
    const agent = new AgentService(llm, new InMemoryStore(), {
      defaultName: 'Friday', defaultUserTitle: 'Boss', timezone: 'Asia/Jakarta', historyLimit: 20, tools: [...CORE_TOOLS, ...VOICE_TOOLS], now: () => NOW,
    });
    await agent.respond('chat1', { text: 'mulai sekarang balas pakai suara terus' });
    expect(await agent.replyMode()).toBe('voice');
  });

  it('always answers in English by default, and in the user\'s language with LANGUAGE=id', async () => {
    const en = setup([text('ok')]);
    await en.agent.handle('chat1', { text: 'halo' });
    expect(en.llm.requests[0].system).toContain('always reply in English, even when the user writes in Indonesian');

    const llm = new FakeLlm([call('forget_fact', { id: 1 })]);
    const store = new InMemoryStore();
    await store.addFact('Kerja di GMF');
    const id = new AgentService(llm, store, { defaultName: 'Friday', defaultUserTitle: 'Boss', timezone: 'Asia/Jakarta', historyLimit: 20, tools: CORE_TOOLS, now: () => NOW, language: 'id' });
    expect(await id.handle('chat1', { text: 'lupakan #1' })).toBe('Hapus ingatan #1: "Kerja di GMF". Lanjutkan, Boss? Balas "ya" atau "tidak".');
    expect(llm.requests[0].system).toContain('reply in the language the user writes in');
    expect(await id.handle('chat1', { text: 'tidak' })).toBe('Baik, Boss. Dibatalkan.');
  });
});
