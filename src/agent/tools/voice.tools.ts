import { z } from 'zod';
import { SETTING_REPLY_MODE } from '../settings';
import { defineTool, Tool } from './tool';

export const replyWithVoice = defineTool({
  spec: {
    name: 'reply_with_voice',
    description:
      'Send THIS reply as a spoken voice note instead of text. Call it whenever the user asks you to answer by voice, ' +
      'speak, read something aloud, or send a voice note. Then write the reply normally; it will be spoken.',
    parameters: { type: 'object', properties: {} },
  },
  args: z.object({}).passthrough(),
  async run(_args, { turn }) {
    if (turn) turn.voiceReply = true;
    return { ok: true, note: 'Your next text reply will be delivered as a voice note.' };
  },
});

export const setReplyMode = defineTool({
  spec: {
    name: 'set_reply_mode',
    description:
      'Change how you reply from now on: "voice" = always voice notes, "text" = always text, ' +
      '"auto" = voice note when the user sends a voice note, text otherwise.',
    parameters: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['auto', 'voice', 'text'] } },
      required: ['mode'],
    },
  },
  args: z.object({ mode: z.enum(['auto', 'voice', 'text']) }),
  async run({ mode }, { store }) {
    await store.setSetting(SETTING_REPLY_MODE, mode);
    return { ok: true, mode };
  },
});

export const VOICE_TOOLS: Tool[] = [replyWithVoice, setReplyMode];
