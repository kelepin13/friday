import { z } from 'zod';
import { defineTool, Tool } from './tool';

export const getCurrentTime = defineTool({
  spec: {
    name: 'get_current_time',
    description: "Current date and time in the user's timezone. Use before answering anything about today, tomorrow or deadlines.",
    parameters: { type: 'object', properties: {} },
  },
  args: z.object({}).passthrough(),
  async run(_args, { now, timezone, messages }) {
    const date = now();
    const local = new Intl.DateTimeFormat(messages.dateLocale, { dateStyle: 'full', timeStyle: 'short', timeZone: timezone }).format(date);
    return { iso: date.toISOString(), local, timezone };
  },
});

export const rememberFact = defineTool({
  spec: {
    name: 'remember_fact',
    description:
      'Save a lasting fact about the user so you remember it in future chats (preferences, people, ongoing plans). Only when the user states it or asks you to remember.',
    parameters: {
      type: 'object',
      properties: { fact: { type: 'string', description: 'The fact, written as one short sentence.' } },
      required: ['fact'],
    },
  },
  args: z.object({ fact: z.string().trim().min(1).max(500) }),
  async run({ fact }, { store }) {
    const saved = await store.addFact(fact);
    return { saved: true, id: saved.id };
  },
});

export const listFacts = defineTool({
  spec: {
    name: 'list_facts',
    description: 'List every saved fact about the user with its id.',
    parameters: { type: 'object', properties: {} },
  },
  args: z.object({}).passthrough(),
  async run(_args, { store }) {
    return { facts: await store.listFacts() };
  },
});

export const forgetFact = defineTool({
  spec: {
    name: 'forget_fact',
    description: 'Delete one saved fact by id. Call list_facts first if you do not know the id.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'integer', description: 'Fact id from list_facts.' } },
      required: ['id'],
    },
  },
  args: z.object({ id: z.coerce.number().int().positive() }),
  requiresConfirmation: true,
  async describe({ id }, { store, messages }) {
    const fact = (await store.listFacts()).find((f) => f.id === id);
    return messages.forgetDescribe(id, fact?.content);
  },
  async run({ id }, { store }) {
    return { deleted: await store.deleteFact(id), id };
  },
});

export const CORE_TOOLS: Tool[] = [getCurrentTime, rememberFact, listFacts, forgetFact];
