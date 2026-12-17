import { BeforeApplicationShutdown, Inject, Logger, Module, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Cron } from 'croner';
import { Server } from 'node:http';
import { join } from 'node:path';
import { Pool } from 'pg';
import { AgentService } from './agent/agent.service';
import { CORE_TOOLS } from './agent/tools/core.tools';
import { DAY_TOOLS } from './agent/tools/day.tools';
import { JOB_TOOLS } from './agent/tools/jobs.tools';
import { PLANNER_TOOLS } from './agent/tools/planner.tools';
import { VOICE_TOOLS } from './agent/tools/voice.tools';
import { MAIL_TOOLS, WEB_TOOLS } from './agent/tools/web.tools';
import { CALENDAR_TOOLS } from './agent/tools/calendar.tools';
import { JOB_EMAIL_TOOLS } from './agent/tools/job-email.tools';
import { TIME_TOOLS } from './agent/tools/time.tools';
import { scheduleDaily, scheduleWeekly } from './briefing/briefing.scheduler';
import { WeeklyReportService } from './briefing/weekly-report';
import { JobStore, localJobStore } from './jobs/job-store';
import { JobHuntStore } from './jobs/jobhunt.store';
import { APP_PREFIX, createAppServer } from './app-channel/app-server';
import { AppStore, PostgresAppStore } from './app-channel/app-store';
import { FcmSender, parseServiceAccount } from './app-channel/fcm';
import { JobEmailWatcher } from './app-channel/job-email-watcher';
import { AppPush, Notifier } from './app-channel/notifier';
import { messagesFor } from './i18n/messages';
import { BriefingService } from './briefing/briefing.service';
import { TelegramChannel } from './channels/telegram/telegram.channel';
import { Env, validateEnv } from './config/env';
import { CALENDAR_PROVIDER, CalendarProvider, GoogleCalendar } from './integrations/google/calendar';
import { Gmail, MAIL_PROVIDER, MailProvider } from './integrations/google/gmail';
import { CALENDAR_EVENTS_SCOPE, CALENDAR_SCOPE, GMAIL_SCOPE, GoogleAccount, GoogleAuthError } from './integrations/google/google-account';
import { CALLBACK_PATH, startOAuthCallbackServer } from './integrations/google/oauth-callback.server';
import { OpenMeteoWeather, WEATHER_PROVIDER, WeatherProvider } from './integrations/weather';
import { GroundedSearch, WEB_SEARCH, WebSearch } from './integrations/web-search';
import { GeminiProvider } from './llm/gemini.provider';
import { LLM_PROVIDER, LlmProvider } from './llm/llm.types';
import { MEMORY_STORE, MemoryStore } from './memory/memory.store';
import { migrate } from './memory/migrate';
import { PostgresStore } from './memory/postgres.store';
import { ReminderDispatcher } from './reminders/reminder.dispatcher';
import { SecretBox } from './security/secret-box';
import { GeminiTts, TEXT_TO_SPEECH, TextToSpeech } from './voice/tts';

const PG_POOL = Symbol('PG_POOL');
const JOB_STORE = Symbol('JOB_STORE');
const APP_STORE = Symbol('APP_STORE');
const APP_RUNTIME = Symbol('APP_RUNTIME');
type Config = ConfigService<Env, true>;

/** Runs migrations, starts Telegram, the app API, the Google login listener and the schedules; stops them on shutdown. */
class Lifecycle implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Friday');
  private readonly crons: Cron[] = [];
  private oauthServer?: Server;
  private appServer?: Server;
  private reminders?: ReminderDispatcher;

  constructor(
    private readonly pool: Pool,
    private readonly telegram: TelegramChannel | null,
    private readonly briefing: BriefingService,
    private readonly google: GoogleAccount | null,
    private readonly config: Config,
    private readonly store: MemoryStore,
    private readonly weekly: WeeklyReportService,
    private readonly notifier: Notifier,
    private readonly app: { server: Server; watcher: JobEmailWatcher | null } | null,
  ) {}

  async onApplicationBootstrap() {
    await migrate(this.pool, join(__dirname, '..', 'migrations'), (m) => this.logger.log(m));
    const m = messagesFor(this.config.get('LANGUAGE'));
    if (this.telegram) {
      try {
        await this.telegram.start();
      } catch (err) {
        throw new Error(`Cannot start the Telegram bot: ${(err as Error).message.replace(/[.!]+$/, '')}. Check TELEGRAM_BOT_TOKEN and the internet connection.`);
      }
    } else {
      this.logger.log('Telegram is off (no TELEGRAM_BOT_TOKEN): the mobile app is the only channel.');
    }

    if (this.app) {
      const port = this.config.get('APP_PORT');
      this.appServer = this.app.server.listen(port, '0.0.0.0');
      this.logger.log(`App API on port ${port} (${APP_PREFIX}/…)`);
      const watcher = this.app.watcher;
      if (watcher) {
        const cron = new Cron('*/30 * * * *', { protect: true }, async () => {
          try {
            await watcher.check();
          } catch (err) {
            this.logger.warn(`Job email check failed: ${(err as Error).message}`);
          }
        });
        this.crons.push(cron);
        this.logger.log('Checking Gmail for job emails every 30 minutes');
      }
    }

    if (this.google) {
      this.oauthServer = startOAuthCallbackServer(
        this.google,
        this.config.get('OAUTH_PORT'),
        (error) =>
          void this.notifier
            .notifyOwner(
              error ? (error instanceof GoogleAuthError ? m.googleError[error.code] : m.googleConnectFailed(error.message)) : m.googleConnectedNotice,
              'system',
            )
            .catch(() => {}),
        this.config.get('LANGUAGE'),
      );
      this.logger.log(`Google login listener on port ${this.config.get('OAUTH_PORT')}`);
    }

    const reminderLog = new Logger('Reminders');
    this.reminders = new ReminderDispatcher({
      store: this.store,
      send: (chatId, text) => this.notifier.notify(chatId, text, 'reminder'),
      timezone: this.config.get('TIMEZONE'),
      messages: m,
      log: (msg) => reminderLog.warn(msg),
    });
    this.reminders.start();

    const owner = this.notifier.ownerChatId;
    if (owner) {
      this.crons.push(
        scheduleDaily(
          this.config.get('BRIEFING_TIME'),
          this.config.get('TIMEZONE'),
          async () => this.notifier.notifyOwner(await this.briefing.compose(owner), 'briefing'),
          (msg) => this.logger.log(msg),
        ),
      );
      if (this.config.get('WEEKLY_REPORT') === 'on') {
        this.crons.push(
          scheduleWeekly(
            this.config.get('WEEKLY_REPORT_DAY'),
            this.config.get('WEEKLY_REPORT_TIME'),
            this.config.get('TIMEZONE'),
            async () => this.notifier.notifyOwner(await this.weekly.compose(owner), 'weekly'),
            (msg) => this.logger.log(msg),
          ),
        );
      }
    } else {
      this.logger.warn('No TELEGRAM_ALLOWED_USER_IDS yet: the morning briefing is off until you add your ID.');
    }
  }

  async beforeApplicationShutdown() {
    for (const c of this.crons) c.stop();
    this.reminders?.stop();
    this.oauthServer?.close();
    this.appServer?.close();
    await this.telegram?.stop().catch(() => {});
    await this.pool.end();
  }
}

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnv })],
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: Config) => new Pool({ connectionString: config.get('DATABASE_URL'), max: 5 }),
    },
    { provide: MEMORY_STORE, inject: [PG_POOL], useFactory: (pool: Pool) => new PostgresStore(pool) },
    {
      provide: JOB_STORE,
      inject: [ConfigService, MEMORY_STORE],
      useFactory: (config: Config, store: MemoryStore): JobStore => {
        const url = config.get('JOBHUNT_API_URL');
        if (!url) return localJobStore(store);
        new Logger('Jobs').log(`Job applications are stored in the Job Hunt API at ${url}`);
        return new JobHuntStore({ baseUrl: url, email: config.get('JOBHUNT_EMAIL'), password: config.get('JOBHUNT_PASSWORD') });
      },
    },
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: Config) => {
        const logger = new Logger('Gemini');
        return new GeminiProvider(config.get('GEMINI_API_KEY'), {
          models: [config.get('GEMINI_MODEL'), config.get('GEMINI_FALLBACK_MODEL')].filter(Boolean),
          cooldownMs: config.get('GEMINI_COOLDOWN_MINUTES') * 60_000,
          thinkingLevel: config.get('GEMINI_THINKING') === 'default' ? undefined : config.get('GEMINI_THINKING'),
          log: (m) => logger.warn(m),
        });
      },
    },
    {
      provide: TEXT_TO_SPEECH,
      inject: [ConfigService],
      useFactory: (config: Config) =>
        new GeminiTts(config.get('GEMINI_API_KEY'), config.get('GEMINI_TTS_MODEL'), config.get('GEMINI_TTS_VOICE')),
    },
    {
      provide: WEATHER_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: Config) =>
        new OpenMeteoWeather(
          config.get('WEATHER_PLACE'),
          config.get('WEATHER_LAT'),
          config.get('WEATHER_LON'),
          config.get('TIMEZONE'),
          fetch,
          config.get('LANGUAGE'),
        ),
    },
    {
      provide: GoogleAccount,
      inject: [ConfigService, MEMORY_STORE],
      useFactory: (config: Config, store: MemoryStore) =>
        config.get('GOOGLE_CLIENT_ID')
          ? new GoogleAccount(
              {
                clientId: config.get('GOOGLE_CLIENT_ID'),
                clientSecret: config.get('GOOGLE_CLIENT_SECRET'),
                redirectUri: `http://127.0.0.1:${config.get('OAUTH_PORT')}${CALLBACK_PATH}`,
                scopes: [
                  config.get('CALENDAR_WRITE') === 'on' ? CALENDAR_EVENTS_SCOPE : CALENDAR_SCOPE,
                  ...(config.get('GMAIL') === 'on' ? [GMAIL_SCOPE] : []),
                ],
              },
              store,
              new SecretBox(config.get('FRIDAY_SECRET')),
            )
          : null,
    },
    {
      provide: CALENDAR_PROVIDER,
      inject: [GoogleAccount, ConfigService],
      useFactory: (google: GoogleAccount | null, config: Config) =>
        google ? new GoogleCalendar(google, config.get('TIMEZONE'), undefined, fetch, config.get('LANGUAGE')) : null,
    },
    {
      provide: MAIL_PROVIDER,
      inject: [GoogleAccount, ConfigService],
      useFactory: (google: GoogleAccount | null, config: Config) => (google && config.get('GMAIL') === 'on' ? new Gmail(google) : null),
    },
    {
      provide: WEB_SEARCH,
      inject: [LLM_PROVIDER, ConfigService],
      useFactory: (llm: LlmProvider, config: Config) => (config.get('WEB_SEARCH') === 'on' ? new GroundedSearch(llm) : null),
    },
    {
      provide: AgentService,
      inject: [LLM_PROVIDER, MEMORY_STORE, ConfigService, WEATHER_PROVIDER, CALENDAR_PROVIDER, MAIL_PROVIDER, WEB_SEARCH, JOB_STORE],
      useFactory: (
        llm: LlmProvider,
        store: MemoryStore,
        config: Config,
        weather: WeatherProvider,
        calendar: CalendarProvider | null,
        mail: MailProvider | null,
        search: WebSearch | null,
        jobs: JobStore,
      ) =>
        new AgentService(llm, store, {
          defaultName: config.get('ASSISTANT_NAME'),
          defaultUserTitle: config.get('USER_TITLE'),
          timezone: config.get('TIMEZONE'),
          historyLimit: config.get('HISTORY_LIMIT'),
          tools: [
            ...CORE_TOOLS,
            ...DAY_TOOLS,
            ...TIME_TOOLS,
            ...(calendar && config.get('CALENDAR_WRITE') === 'on' ? CALENDAR_TOOLS : []),
            ...PLANNER_TOOLS,
            ...JOB_TOOLS,
            ...(mail ? [...MAIL_TOOLS, ...JOB_EMAIL_TOOLS] : []),
            ...(search ? WEB_TOOLS : []),
            ...VOICE_TOOLS,
          ],
          weather,
          calendar,
          mail,
          search,
          jobs,
          language: config.get('LANGUAGE'),
          // More tools means longer chains (search, then save a note, then set a reminder).
          maxSteps: 8,
        }),
    },
    {
      provide: BriefingService,
      inject: [AgentService, WEATHER_PROVIDER, CALENDAR_PROVIDER, ConfigService, MAIL_PROVIDER, MEMORY_STORE, JOB_STORE],
      useFactory: (
        agent: AgentService,
        weather: WeatherProvider,
        calendar: CalendarProvider | null,
        config: Config,
        mail: MailProvider | null,
        store: MemoryStore,
        jobs: JobStore,
      ) => {
        const logger = new Logger('Briefing');
        return new BriefingService(agent, weather, calendar, config.get('TIMEZONE'), undefined, (m) => logger.warn(m), config.get('LANGUAGE'), { mail, store, jobs });
      },
    },
    {
      provide: WeeklyReportService,
      inject: [AgentService, ConfigService, JOB_STORE],
      useFactory: (agent: AgentService, config: Config, jobs: JobStore) => {
        const logger = new Logger('Weekly');
        return new WeeklyReportService(agent, () => jobs, config.get('TIMEZONE'), undefined, config.get('LANGUAGE'), (m) => logger.warn(m));
      },
    },
    {
      provide: TelegramChannel,
      inject: [AgentService, ConfigService, TEXT_TO_SPEECH, BriefingService, GoogleAccount, WeeklyReportService],
      useFactory: (agent: AgentService, config: Config, tts: TextToSpeech, briefing: BriefingService, google: GoogleAccount | null, weekly: WeeklyReportService) => {
        if (!config.get('TELEGRAM_BOT_TOKEN')) return null;
        const logger = new Logger('Telegram');
        return new TelegramChannel(agent, {
          token: config.get('TELEGRAM_BOT_TOKEN'),
          allowedUserIds: config.get('TELEGRAM_ALLOWED_USER_IDS'),
          log: (m) => logger.log(m),
          tts,
          briefing,
          weekly,
          google,
          language: config.get('LANGUAGE'),
        });
      },
    },
    { provide: APP_STORE, inject: [PG_POOL], useFactory: (pool: Pool): AppStore => new PostgresAppStore(pool) },
    {
      provide: AppPush,
      inject: [ConfigService, APP_STORE],
      useFactory: (config: Config, appStore: AppStore) => {
        if (!config.get('APP_JWT_SECRET')) return null;
        const logger = new Logger('Push');
        const raw = config.get('FIREBASE_SERVICE_ACCOUNT');
        const sender = raw ? new FcmSender(parseServiceAccount(raw)) : null;
        if (!sender) logger.warn('FIREBASE_SERVICE_ACCOUNT is empty: notifications appear in the app, but no push is sent to the phone.');
        return new AppPush(appStore, sender, messagesFor(config.get('LANGUAGE')), (m) => logger.warn(m));
      },
    },
    {
      provide: Notifier,
      inject: [TelegramChannel, AppPush],
      useFactory: (tg: TelegramChannel | null, push: AppPush | null) => new Notifier(tg, push),
    },
    {
      provide: APP_RUNTIME,
      inject: [ConfigService, AgentService, MEMORY_STORE, APP_STORE, BriefingService, MAIL_PROVIDER, TEXT_TO_SPEECH, JOB_STORE, AppPush],
      useFactory: (
        config: Config,
        agent: AgentService,
        store: MemoryStore,
        appStore: AppStore,
        briefing: BriefingService,
        mail: MailProvider | null,
        tts: TextToSpeech,
        jobs: JobStore,
        push: AppPush | null,
      ) => {
        if (!push) return null;
        const logger = new Logger('App');
        const server = createAppServer({
          agent, store, appStore, briefing, mail, tts,
          jwtSecret: config.get('APP_JWT_SECRET'),
          ownerEmail: config.get('APP_OWNER_EMAIL') || config.get('JOBHUNT_EMAIL'),
          lang: config.get('LANGUAGE'),
          log: (m) => logger.warn(m),
        });
        const messages = messagesFor(config.get('LANGUAGE'));
        const watcher = mail ? new JobEmailWatcher(mail, jobs, appStore, push, messages, undefined, (m) => logger.log(m)) : null;
        return { server, watcher };
      },
    },
    {
      provide: Lifecycle,
      inject: [PG_POOL, TelegramChannel, BriefingService, GoogleAccount, ConfigService, MEMORY_STORE, WeeklyReportService, Notifier, APP_RUNTIME],
      useFactory: (
        pool: Pool,
        tg: TelegramChannel | null,
        briefing: BriefingService,
        google: GoogleAccount | null,
        config: Config,
        store: MemoryStore,
        weekly: WeeklyReportService,
        notifier: Notifier,
        app: { server: Server; watcher: JobEmailWatcher | null } | null,
      ) => new Lifecycle(pool, tg, briefing, google, config, store, weekly, notifier, app),
    },
  ],
})
export class AppModule {}
