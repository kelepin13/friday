import type { Update } from 'grammy/types';
import { AgentService } from '../src/agent/agent.service';
import { TelegramChannel } from '../src/channels/telegram/telegram.channel';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { FakeLlm } from './fake-llm';

const PIN = 111;
let updateId = 1;
const command = (body: string): Update => ({
  update_id: updateId++,
  message: {
    message_id: updateId,
    date: 1_700_000_000,
    chat: { id: PIN, type: 'private', first_name: 'Pin' },
    from: { id: PIN, is_bot: false, first_name: 'Pin' },
    text: body,
    entities: [{ type: 'bot_command', offset: 0, length: body.split(' ')[0].length }],
  },
});

function setup(language: 'en' | 'id' = 'en') {
  const store = new InMemoryStore();
  const agent = new AgentService(new FakeLlm([]), store, { defaultName: 'Friday', defaultUserTitle: 'Pin', timezone: 'Asia/Jakarta', historyLimit: 20, tools: [], language });
  const channel = new TelegramChannel(agent, { token: '123:test', allowedUserIds: [String(PIN)], log: () => {}, language });
  channel.bot.botInfo = { id: 1, is_bot: true, first_name: 'Friday', username: 'friday_test_bot' } as typeof channel.bot.botInfo;
  const sent: Array<{ method: string; payload: Record<string, unknown> }> = [];
  channel.bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: true } as never;
  });
  const replies = () => sent.filter((s) => s.method === 'sendMessage').map((s) => s.payload.text as string);
  return { store, channel, replies, sent };
}

describe('Telegram planner commands', () => {
  it('/reminders lists upcoming reminders for this chat with their repeat', async () => {
    const { store, channel, replies } = setup();
    await channel.bot.handleUpdate(command('/reminders'));
    await store.addReminder({ chatId: '111', text: 'Stand-up', dueAt: new Date('2026-11-09T01:00:00Z'), repeat: 'weekdays' });
    await store.addReminder({ chatId: '111', text: 'Call the bank', dueAt: new Date('2026-11-06T08:00:00Z'), repeat: 'none' });
    await channel.bot.handleUpdate(command('/reminders'));
    expect(replies()[0]).toMatch(/^No reminders set/);
    expect(replies()[1]).toBe(
      'Upcoming reminders:\n#2 Fri 6 Nov, 15:00: Call the bank\n#1 Mon 9 Nov, 08:00 (every weekday): Stand-up\n\nSay "cancel reminder #number" to remove one.',
    );
  });

  it('/jobs shows open applications with their next step; /lamaran works too', async () => {
    const { store, channel, replies } = setup('id');
    await store.addJob({ company: 'HENNGE', role: 'GIP', status: 'interviewing', location: 'Tokyo', url: null, appliedOn: '2026-11-01', nextAction: 'Coding test', nextActionOn: '2026-11-10', notes: null });
    await store.addJob({ company: 'Old', role: 'Dev', status: 'rejected', location: null, url: null, appliedOn: null, nextAction: null, nextActionOn: null, notes: null });
    await channel.bot.handleUpdate(command('/lamaran'));
    await channel.bot.handleUpdate(command('/jobs'));
    expect(replies()[0]).toBe('Lamaran yang masih berjalan:\n#1 GIP — HENNGE [wawancara]\n   → Coding test (2026-11-10)');
    expect(replies()[1]).toBe(replies()[0]);
  });

  it('/notes shows the latest notes, shortened to one line', async () => {
    const { store, channel, replies } = setup();
    await store.addNote(`Line one\nline two ${'word '.repeat(40)}`);
    await channel.bot.handleUpdate(command('/notes'));
    const [first] = replies()[0].split('\n').slice(1);
    expect(first).toMatch(/^#1 Line one line two word/);
    expect(first.endsWith('…')).toBe(true);
    expect(first.length).toBeLessThan(140);
  });

  it('sends reminders to the chat they belong to', async () => {
    const { channel, sent } = setup();
    await channel.notify('555', '⏰ Reminder: x');
    expect(sent.at(-1)).toMatchObject({ method: 'sendMessage', payload: { chat_id: '555', text: '⏰ Reminder: x' } });
  });
});
