import { validateEnv } from '../src/config/env';

const base = { TELEGRAM_BOT_TOKEN: 't', GEMINI_API_KEY: 'k', DATABASE_URL: 'postgresql://x' };

describe('validateEnv', () => {
  it('fills defaults', () => {
    expect(validateEnv(base)).toMatchObject({
      ASSISTANT_NAME: 'Friday',
      USER_TITLE: 'Boss',
      GEMINI_MODEL: 'gemini-flash-latest',
      TIMEZONE: 'Asia/Jakarta',
      HISTORY_LIMIT: 20,
      TELEGRAM_ALLOWED_USER_IDS: [],
    });
  });
  it('parses the allow list', () => {
    expect(validateEnv({ ...base, TELEGRAM_ALLOWED_USER_IDS: ' 123, 456 ' }).TELEGRAM_ALLOWED_USER_IDS).toEqual(['123', '456']);
  });
  it('lists every problem at once', () => {
    expect(() => validateEnv({ TELEGRAM_ALLOWED_USER_IDS: 'abc' })).toThrow(
      /TELEGRAM_ALLOWED_USER_IDS[\s\S]*GEMINI_API_KEY[\s\S]*DATABASE_URL/,
    );
    // Telegram or the app: at least one channel is needed.
    expect(() => validateEnv({ GEMINI_API_KEY: 'k', DATABASE_URL: 'postgresql://x' })).toThrow(/TELEGRAM_BOT_TOKEN is missing/);
    expect(validateEnv({ GEMINI_API_KEY: 'k', DATABASE_URL: 'postgresql://x', APP_JWT_SECRET: 'a-long-jobhunt-secret', JOBHUNT_EMAIL: 'a@b.c' }).TELEGRAM_BOT_TOKEN).toBe('');
    expect(() => validateEnv({ GEMINI_API_KEY: 'k', DATABASE_URL: 'postgresql://x', APP_JWT_SECRET: 'a-long-jobhunt-secret' })).toThrow(/APP_OWNER_EMAIL/);
  });

  it('has voice and briefing defaults', () => {
    expect(validateEnv(base)).toMatchObject({ GEMINI_TTS_MODEL: 'gemini-3.8-flash-tts', GEMINI_TTS_VOICE: 'Kore', BRIEFING_TIME: '06:00', WEATHER_PLACE: 'Tangerang Selatan' });
  });
  it('checks the briefing time format', () => {
    expect(() => validateEnv({ ...base, BRIEFING_TIME: '6 pagi' })).toThrow(/BRIEFING_TIME must be HH:MM/);
  });
  it('needs both Google values and a long FRIDAY_SECRET once Google is used', () => {
    expect(() => validateEnv({ ...base, GOOGLE_CLIENT_ID: 'id' })).toThrow(/GOOGLE_CLIENT_SECRET[\s\S]*FRIDAY_SECRET/);
    expect(() => validateEnv({ ...base, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', FRIDAY_SECRET: 'short' })).toThrow(/FRIDAY_SECRET/);
    expect(validateEnv({ ...base, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', FRIDAY_SECRET: 'x'.repeat(32) }).GOOGLE_CLIENT_ID).toBe('id');
  });
});
