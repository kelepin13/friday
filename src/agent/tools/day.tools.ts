import { z } from 'zod';
import { GoogleAuthError } from '../../integrations/google/google-account';
import { defineTool, Tool } from './tool';

const dayArg = z.object({ day: z.enum(['today', 'tomorrow']).default('today') });
const dayParams = {
  type: 'object',
  properties: { day: { type: 'string', enum: ['today', 'tomorrow'], description: 'today or tomorrow' } },
};
const offset = (day: 'today' | 'tomorrow') => (day === 'today' ? 0 : 1);

export const getWeather = defineTool({
  spec: {
    name: 'get_weather',
    description: "Weather forecast for the user's city for today or tomorrow: conditions, temperature range, chance of rain and rainy hours.",
    parameters: dayParams,
  },
  args: dayArg,
  async run({ day }, { weather }) {
    if (!weather) return { error: 'Weather is not available.' };
    return { ...(await weather.forecast(offset(day))) };
  },
});

export const getCalendarEvents = defineTool({
  spec: {
    name: 'get_calendar_events',
    description: "Events in the user's Google Calendar for today or tomorrow (read-only).",
    parameters: dayParams,
  },
  args: dayArg,
  async run({ day }, { calendar }) {
    if (calendar === null || calendar === undefined) return { error: 'Google Calendar is not set up in .env.' };
    try {
      if (!(await calendar.isConnected())) return { error: 'Google Calendar is not connected yet. The user can send /google.' };
      return { events: await calendar.eventsForDay(offset(day)) };
    } catch (err) {
      return { error: err instanceof GoogleAuthError ? err.message : `Calendar unavailable: ${(err as Error).message}` };
    }
  },
});

export const DAY_TOOLS: Tool[] = [getWeather, getCalendarEvents];
