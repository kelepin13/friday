import { z } from 'zod';
import { describeWhen, fromLocal, toLocal } from '../../reminders/time';
import { defineTool, Tool, ToolContext } from './tool';

const REPEATS = ['none', 'daily', 'weekdays', 'weekly'] as const;
const LOCAL_FORMAT = 'YYYY-MM-DDTHH:MM in the user\'s timezone, e.g. 2026-11-06T15:30';

const when = (date: Date, ctx: ToolContext) => describeWhen(date, ctx.timezone, ctx.messages.dateLocale);

export const setReminder = defineTool({
  spec: {
    name: 'set_reminder',
    description:
      'Schedule a message that Friday sends the user at a given time ("remind me at 3pm to call the bank", "every weekday at 8"). ' +
      'Give either `at` (local wall-clock time) or `in_minutes`. Work out the date from the current time in your instructions.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'What to remind about, written as the reminder itself ("Call the bank").' },
        at: { type: 'string', description: `When, as ${LOCAL_FORMAT}.` },
        in_minutes: { type: 'integer', description: 'Alternative to `at`: minutes from now.' },
        repeat: { type: 'string', enum: [...REPEATS], description: 'none (default), daily, weekdays (Mon–Fri) or weekly.' },
      },
      required: ['text'],
    },
  },
  args: z
    .object({
      text: z.string().trim().min(1).max(500),
      at: z.string().trim().optional(),
      in_minutes: z.coerce.number().int().min(1).max(60 * 24 * 366).optional(),
      repeat: z.enum(REPEATS).default('none'),
    })
    .refine((a) => a.at || a.in_minutes, { message: 'give `at` or `in_minutes`' }),
  async run({ text, at, in_minutes, repeat }, ctx) {
    const now = ctx.now();
    const dueAt = in_minutes ? new Date(now.getTime() + in_minutes * 60_000) : fromLocal(at!, ctx.timezone);
    if (!dueAt) return { error: `Could not read the time "${at}". Use ${LOCAL_FORMAT}.` };
    if (dueAt.getTime() <= now.getTime()) return { error: `${toLocal(dueAt, ctx.timezone)} is in the past (now: ${toLocal(now, ctx.timezone)}).` };
    const saved = await ctx.store.addReminder({ chatId: ctx.chatId, text, dueAt, repeat });
    return { saved: true, id: saved.id, when: when(dueAt, ctx), local_time: toLocal(dueAt, ctx.timezone), repeat: ctx.messages.repeatLabel[repeat] };
  },
});

export const listReminders = defineTool({
  spec: {
    name: 'list_reminders',
    description: 'List upcoming reminders with their ids.',
    parameters: { type: 'object', properties: {} },
  },
  args: z.object({}).passthrough(),
  async run(_args, ctx) {
    const reminders = await ctx.store.listReminders(ctx.chatId);
    return { reminders: reminders.map((r) => ({ id: r.id, text: r.text, when: when(r.dueAt, ctx), repeat: ctx.messages.repeatLabel[r.repeat] })) };
  },
});

export const cancelReminder = defineTool({
  spec: {
    name: 'cancel_reminder',
    description: 'Cancel a reminder (all future repeats too). Call list_reminders first if you do not know the id.',
    parameters: { type: 'object', properties: { id: { type: 'integer', description: 'Reminder id.' } }, required: ['id'] },
  },
  args: z.object({ id: z.coerce.number().int().positive() }),
  requiresConfirmation: true,
  async describe({ id }, ctx) {
    const r = await ctx.store.getReminder(id);
    return r ? ctx.messages.cancelReminderDescribe(id, r.text, when(r.dueAt, ctx)) : ctx.messages.cancelReminderDescribe(id, '?', '?');
  },
  async run({ id }, { store }) {
    return { found: await store.cancelReminder(id), id };
  },
});

export const saveNote = defineTool({
  spec: {
    name: 'save_note',
    description:
      'Keep a note for the user (an idea, a list, an address, anything they want to look up later). ' +
      'Use remember_fact instead for lasting facts about the user themselves.',
    parameters: { type: 'object', properties: { content: { type: 'string', description: 'The note, in full.' } }, required: ['content'] },
  },
  args: z.object({ content: z.string().trim().min(1).max(4000) }),
  async run({ content }, { store }) {
    const note = await store.addNote(content);
    return { saved: true, id: note.id };
  },
});

export const searchNotes = defineTool({
  spec: {
    name: 'search_notes',
    description: "Search the user's notes by words they contain (all words must match). An empty query returns the latest notes.",
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to look for. Try one or two key words.' },
        limit: { type: 'integer', description: 'At most this many notes (default 10).' },
      },
    },
  },
  args: z.object({ query: z.string().default(''), limit: z.coerce.number().int().min(1).max(30).default(10) }),
  async run({ query, limit }, { store, timezone }) {
    const notes = await store.searchNotes(query, limit);
    return { notes: notes.map((n) => ({ id: n.id, content: n.content, saved: toLocal(n.createdAt, timezone).slice(0, 10) })) };
  },
});

export const deleteNote = defineTool({
  spec: {
    name: 'delete_note',
    description: 'Delete one note by id. Search first if you do not know the id.',
    parameters: { type: 'object', properties: { id: { type: 'integer', description: 'Note id.' } }, required: ['id'] },
  },
  args: z.object({ id: z.coerce.number().int().positive() }),
  requiresConfirmation: true,
  async describe({ id }, { store, messages }) {
    return messages.deleteNoteDescribe(id, (await store.getNote(id))?.content ?? '?');
  },
  async run({ id }, { store }) {
    return { found: await store.deleteNote(id), id };
  },
});

export const PLANNER_TOOLS: Tool[] = [setReminder, listReminders, cancelReminder, saveNote, searchNotes, deleteNote];
