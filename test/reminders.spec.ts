import { AgentService } from '../src/agent/agent.service';
import { CORE_TOOLS } from '../src/agent/tools/core.tools';
import { PLANNER_TOOLS } from '../src/agent/tools/planner.tools';
import { messagesFor } from '../src/i18n/messages';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { ReminderDispatcher } from '../src/reminders/reminder.dispatcher';
import { describeWhen, fromLocal, nextDue, toLocal } from '../src/reminders/time';
import { call, FakeLlm, text } from './fake-llm';

const TZ = 'Asia/Jakarta';
const NOW = new Date('2026-11-06T02:20:00Z'); // Friday 6 Nov, 09:20 WIB

describe('local time helpers', () => {
  it('converts wall-clock time in a zone to an instant and back', () => {
    expect(fromLocal('2026-11-06T15:30', TZ)?.toISOString()).toBe('2026-11-06T08:30:00.000Z');
    expect(fromLocal('2026-11-06 15:30', TZ)?.toISOString()).toBe('2026-11-06T08:30:00.000Z');
    expect(toLocal(new Date('2026-11-06T08:30:00Z'), TZ)).toBe('2026-11-06T15:30');
    expect(toLocal(new Date('2026-11-06T17:00:00Z'), TZ)).toBe('2026-11-07T00:00');
  });

  it('handles zones with daylight saving', () => {
    expect(fromLocal('2026-07-01T09:00', 'Europe/Berlin')?.toISOString()).toBe('2026-07-01T07:00:00.000Z');
    expect(fromLocal('2026-12-01T09:00', 'Europe/Berlin')?.toISOString()).toBe('2026-12-01T08:00:00.000Z');
  });

  it('rejects text that is not a real local date-time', () => {
    for (const bad of ['tomorrow 3pm', '2026-11-06', '2026-02-30T10:00', '2026-11-06T25:00', '']) expect(fromLocal(bad, TZ)).toBeNull();
  });

  it('formats a reminder time for people', () => {
    expect(describeWhen(new Date('2026-11-06T08:30:00Z'), TZ, 'en-GB')).toBe('Fri 6 Nov, 15:30');
  });
});

describe('nextDue', () => {
  const at = (local: string) => fromLocal(local, TZ)!;
  it('returns null for one-off reminders', () => {
    expect(nextDue(at('2026-11-06T08:00'), 'none', NOW, TZ)).toBeNull();
  });
  it('moves daily and weekly reminders forward at the same wall-clock time', () => {
    expect(toLocal(nextDue(at('2026-11-06T08:00'), 'daily', NOW, TZ)!, TZ)).toBe('2026-11-07T08:00');
    expect(toLocal(nextDue(at('2026-11-06T08:00'), 'weekly', NOW, TZ)!, TZ)).toBe('2026-11-13T08:00');
  });
  it('skips weekends for weekday reminders', () => {
    // Friday 08:00 -> Monday 08:00
    expect(toLocal(nextDue(at('2026-11-06T08:00'), 'weekdays', NOW, TZ)!, TZ)).toBe('2026-11-09T08:00');
  });
  it('skips occurrences missed while Friday was off, so only one message goes out', () => {
    expect(toLocal(nextDue(at('2026-10-30T08:00'), 'daily', NOW, TZ)!, TZ)).toBe('2026-11-07T08:00');
  });
});

describe('ReminderDispatcher', () => {
  function setup(now = NOW) {
    const store = new InMemoryStore();
    const sent: Array<[string, string]> = [];
    const logs: string[] = [];
    let fail = false;
    const dispatcher = new ReminderDispatcher({
      store,
      timezone: TZ,
      messages: messagesFor('en'),
      now: () => now,
      log: (m) => logs.push(m),
      send: async (chatId, t) => {
        if (fail) throw new Error('Telegram down');
        sent.push([chatId, t]);
      },
    });
    return { store, sent, logs, dispatcher, breakSending: () => (fail = true) };
  }

  it('sends due reminders once and leaves future ones alone', async () => {
    const { store, sent, dispatcher } = setup();
    await store.addReminder({ chatId: '111', text: 'Call the bank', dueAt: new Date(NOW.getTime() - 30_000), repeat: 'none' });
    await store.addReminder({ chatId: '111', text: 'Later', dueAt: new Date(NOW.getTime() + 3_600_000), repeat: 'none' });

    expect(await dispatcher.tick()).toBe(1);
    expect(await dispatcher.tick()).toBe(0);
    expect(sent).toEqual([['111', '⏰ Reminder: Call the bank']]);
    expect((await store.listReminders('111')).map((r) => r.text)).toEqual(['Later']);
  });

  it('marks reminders sent late and reschedules repeating ones', async () => {
    const { store, sent, dispatcher } = setup();
    const r = await store.addReminder({ chatId: '111', text: 'Stand-up', dueAt: fromLocal('2026-11-06T08:00', TZ)!, repeat: 'weekdays' });
    await dispatcher.tick();
    expect(sent[0][1]).toContain('Sent late');
    expect(toLocal((await store.getReminder(r.id))!.dueAt, TZ)).toBe('2026-11-09T08:00');
  });

  it('logs and carries on when sending fails', async () => {
    const { store, logs, dispatcher, breakSending } = setup();
    await store.addReminder({ chatId: '111', text: 'x', dueAt: NOW, repeat: 'none' });
    breakSending();
    expect(await dispatcher.tick()).toBe(0);
    expect(logs[0]).toMatch(/could not be sent: Telegram down/);
    // Queued again a minute later rather than lost.
    expect((await store.listReminders('111')).map((r) => [r.text, r.dueAt.getTime() - NOW.getTime()])).toEqual([['x', 60_000]]);
  });
});

describe('reminder and note tools', () => {
  function setup(script: ConstructorParameters<typeof FakeLlm>[0]) {
    const llm = new FakeLlm(script);
    const store = new InMemoryStore();
    const agent = new AgentService(llm, store, {
      defaultName: 'Friday',
      defaultUserTitle: 'Pin',
      timezone: TZ,
      historyLimit: 20,
      tools: [...CORE_TOOLS, ...PLANNER_TOOLS],
      now: () => NOW,
    });
    const lastResult = (i: number) => {
      const part = llm.requests[i].turns.at(-1)!.parts[0];
      if (part.type !== 'tool_result') throw new Error('expected a tool result');
      return part.result as Record<string, any>;
    };
    return { llm, store, agent, lastResult };
  }

  it('puts the exact local time in the prompt so the model can work out dates', async () => {
    const { llm, agent } = setup([text('ok')]);
    await agent.handle('111', { text: 'hi' });
    expect(llm.requests[0].system).toContain('local time 2026-11-06T09:20');
  });

  it('sets a reminder for the chat it was asked in, from local time or minutes', async () => {
    const { store, agent, lastResult } = setup([
      call('set_reminder', { text: 'Call the bank', at: '2026-11-06T15:00' }),
      text('Set for 15:00.'),
      call('set_reminder', { text: 'Tea', in_minutes: 10, repeat: 'daily' }),
      text('ok'),
    ]);
    await agent.handle('111', { text: 'remind me at 3pm to call the bank' });
    expect(lastResult(1)).toMatchObject({ saved: true, local_time: '2026-11-06T15:00', when: 'Fri 6 Nov, 15:00', repeat: 'once' });
    await agent.handle('111', { text: 'tea in 10 min, daily' });
    expect(lastResult(3)).toMatchObject({ local_time: '2026-11-06T09:30', repeat: 'every day' });
    expect((await store.listReminders('111')).map((r) => r.text)).toEqual(['Tea', 'Call the bank']);
    expect(await store.listReminders('other')).toEqual([]);
  });

  it('refuses times in the past or that it cannot read', async () => {
    const { store, agent, lastResult } = setup([
      call('set_reminder', { text: 'x', at: '2026-11-06T08:00' }),
      text('That has passed.'),
      call('set_reminder', { text: 'x', at: 'tomorrow' }),
      text('?'),
    ]);
    await agent.handle('111', { text: 'remind me at 8am' });
    expect(lastResult(1).error).toMatch(/in the past/);
    await agent.handle('111', { text: 'remind me tomorrow' });
    expect(lastResult(3).error).toMatch(/Could not read the time/);
    expect(await store.listReminders('111')).toEqual([]);
  });

  it('asks before cancelling a reminder', async () => {
    const { store, agent } = setup([call('cancel_reminder', { id: 1 })]);
    await store.addReminder({ chatId: '111', text: 'Call the bank', dueAt: fromLocal('2026-11-06T15:00', TZ)!, repeat: 'none' });
    expect(await agent.handle('111', { text: 'cancel the bank reminder' })).toBe(
      'Cancel reminder #1 "Call the bank" (Fri 6 Nov, 15:00). Shall I go ahead, Pin? Reply "yes" or "no".',
    );
    expect(await store.listReminders('111')).toHaveLength(1);
    expect(await agent.handle('111', { text: 'yes' })).toBe('Done, Pin.');
    expect(await store.listReminders('111')).toEqual([]);
  });

  it('reports when the thing to delete is already gone', async () => {
    const { agent } = setup([call('delete_note', { id: 9 })]);
    await agent.handle('111', { text: 'delete note 9' });
    expect(await agent.handle('111', { text: 'yes' })).toBe("I couldn't find #9; it may already be gone.");
  });

  it('saves notes and finds them by every word', async () => {
    const { store, agent, lastResult } = setup([
      call('save_note', { content: 'Taiwan Gold Card needs a degree certificate and 2 years of experience' }),
      text('Noted.'),
      call('search_notes', { query: 'gold degree' }),
      text('Found it.'),
    ]);
    await store.addNote('Japan visa: certificate of eligibility first');
    await agent.handle('111', { text: 'note this' });
    await agent.handle('111', { text: 'what did I note about the gold card degree?' });
    expect(lastResult(3).notes).toEqual([expect.objectContaining({ id: 2, content: expect.stringContaining('Gold Card') })]);
    expect((await store.searchNotes('', 10)).map((n) => n.id)).toEqual([2, 1]);
  });
});
