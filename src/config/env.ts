import { z } from 'zod';

const csvOfIds = z
  .string()
  .default('')
  .transform((raw) =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .refine((ids) => ids.every((id) => /^\d+$/.test(id)), {
    message: 'must be comma-separated numeric Telegram user IDs',
  });

const required = (hint: string) =>
  z.string({ required_error: `is missing (${hint})` }).trim().min(1, `is empty (${hint})`);

export const envSchema = z
  .object({
  /** Empty = Telegram off (the mobile app is the only channel; needs APP_JWT_SECRET). */
  TELEGRAM_BOT_TOKEN: z.string().trim().default(''),
  TELEGRAM_ALLOWED_USER_IDS: csvOfIds,
  GEMINI_API_KEY: required('get one at https://aistudio.google.com/apikey'),
  GEMINI_MODEL: z.string().min(1).default('gemini-flash-latest'),
  /** Used when the main model is overloaded (503) or out of free quota (429). Empty = no fallback. */
  GEMINI_FALLBACK_MODEL: z.string().trim().default('gemini-flash-lite-latest'),
  /** How much Gemini thinks before answering: low (fastest, fine for a chat assistant), medium, high, or default (the model's own). */
  GEMINI_THINKING: z.enum(['low', 'medium', 'high', 'default']).default('low'),
  /** After the main model fails, use the model that last answered for this many minutes before trying the main one again. */
  GEMINI_COOLDOWN_MINUTES: z.coerce.number().min(1).max(24 * 60).default(15),
  /** Language Friday speaks: en (English) or id (Indonesian). */
  LANGUAGE: z.enum(['en', 'id']).default('en'),
  ASSISTANT_NAME: z.string().min(1).default('Friday'),
  USER_TITLE: z.string().min(1).default('Boss'),
  TIMEZONE: z.string().min(1).default('Asia/Jakarta'),
  HISTORY_LIMIT: z.coerce.number().int().min(2).max(100).default(20),
  DATABASE_URL: required('docker-compose.yml sets it for you'),

  // Voice replies (Gemini text-to-speech, same API key)
  GEMINI_TTS_MODEL: z.string().min(1).default('gemini-3.8-flash-tts'),
  GEMINI_TTS_VOICE: z.string().min(1).default('Kore'),

  // Morning briefing
  BRIEFING_TIME: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM, e.g. 06:00')
    .default('06:00'),
  WEATHER_PLACE: z.string().min(1).default('Tangerang Selatan'),
  WEATHER_LAT: z.coerce.number().min(-90).max(90).default(-6.2886),
  WEATHER_LON: z.coerce.number().min(-180).max(180).default(106.7179),

  /** Web search through Gemini's Google Search grounding (same API key; counts against its own free quota). */
  WEB_SEARCH: z.enum(['on', 'off']).default('on'),

  // Google Calendar and Gmail (optional: leave empty to skip)
  GOOGLE_CLIENT_ID: z.string().trim().default(''),
  GOOGLE_CLIENT_SECRET: z.string().trim().default(''),
  OAUTH_PORT: z.coerce.number().int().min(1024).max(65535).default(8085),
  /** Encrypts the Google refresh token at rest. Any long random string. */
  FRIDAY_SECRET: z.string().trim().default(''),
  /** Also ask for read-only Gmail access when connecting Google. */
  GMAIL: z.enum(['on', 'off']).default('on'),
  /** Ask for permission to create calendar events (each one still needs your "yes"). off = read-only calendar. */
  CALENDAR_WRITE: z.enum(['on', 'off']).default('on'),

  // Weekly job-hunt report
  WEEKLY_REPORT: z.enum(['on', 'off']).default('on'),
  WEEKLY_REPORT_DAY: z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']).default('sun'),
  WEEKLY_REPORT_TIME: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM, e.g. 19:00')
    .default('19:00'),

  // Job Hunt app (optional): share one job list between Friday and the mobile app
  JOBHUNT_API_URL: z.string().trim().default(''),
  JOBHUNT_EMAIL: z.string().trim().default(''),
  JOBHUNT_PASSWORD: z.string().default(''),

  // Mobile app channel (optional)
  /** The Job Hunt backend's JWT_SECRET: the app signs in there and Friday trusts the same token. Empty = app channel off. */
  APP_JWT_SECRET: z.string().trim().default(''),
  /** The only account allowed to use Friday from the app. Default: JOBHUNT_EMAIL. */
  APP_OWNER_EMAIL: z.string().trim().default(''),
  APP_PORT: z.coerce.number().int().min(1024).max(65535).default(8080),
  /** Firebase service account JSON (or base64 of it) for push notifications. Empty = no push. */
  FIREBASE_SERVICE_ACCOUNT: z.string().trim().default(''),
}).superRefine((env, ctx) => {
  if (!env.TELEGRAM_BOT_TOKEN && !env.APP_JWT_SECRET) {
    ctx.addIssue({ code: 'custom', path: ['TELEGRAM_BOT_TOKEN'], message: 'is missing (get one from @BotFather on Telegram, or set APP_JWT_SECRET to use the mobile app instead)' });
  }
  if (env.APP_JWT_SECRET) {
    if (env.APP_JWT_SECRET.length < 16) ctx.addIssue({ code: 'custom', path: ['APP_JWT_SECRET'], message: 'must be the Job Hunt backend\'s JWT_SECRET (at least 16 characters)' });
    if (!env.APP_OWNER_EMAIL && !env.JOBHUNT_EMAIL) ctx.addIssue({ code: 'custom', path: ['APP_OWNER_EMAIL'], message: 'is needed when APP_JWT_SECRET is set (your Job Hunt login email)' });
  }
  const google = Boolean(env.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_SECRET);
  if (google && !(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET)) {
    ctx.addIssue({ code: 'custom', path: ['GOOGLE_CLIENT_SECRET'], message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set' });
  }
  if (env.JOBHUNT_API_URL) {
    if (!/^https?:\/\//.test(env.JOBHUNT_API_URL)) ctx.addIssue({ code: 'custom', path: ['JOBHUNT_API_URL'], message: 'must start with http:// or https://' });
    if (!env.JOBHUNT_EMAIL || !env.JOBHUNT_PASSWORD) {
      ctx.addIssue({ code: 'custom', path: ['JOBHUNT_EMAIL'], message: 'JOBHUNT_EMAIL and JOBHUNT_PASSWORD are needed when JOBHUNT_API_URL is set' });
    }
  }
  if (google && env.FRIDAY_SECRET.length < 16) {
    ctx.addIssue({ code: 'custom', path: ['FRIDAY_SECRET'], message: 'must be at least 16 random characters when Google is configured' });
  }
});

export type Env = z.infer<typeof envSchema>;

/** Used by ConfigModule: fail fast at startup with a readable list of problems. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')} ${i.message}`).join('\n');
    throw new Error(`Invalid configuration in .env:\n${problems}`);
  }
  return parsed.data;
}
