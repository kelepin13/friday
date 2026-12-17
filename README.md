# Friday

[![CI](https://github.com/kelepin13/friday/actions/workflows/ci.yml/badge.svg)](https://github.com/kelepin13/friday/actions/workflows/ci.yml) ![TypeScript](https://img.shields.io/badge/TypeScript-NestJS-3178c6) ![License: MIT](https://img.shields.io/badge/license-MIT-green)

A personal AI assistant you talk to in its own mobile app ([friday-app](https://github.com/kelepin13/friday-app), with push notifications) or on Telegram. Friday has a persona and name you can change from chat, and it remembers facts about you between conversations. It understands voice notes and answers them with its own voice. It sets reminders and sends them on time, keeps notes, tracks your job applications (and spots rejections and interview invites in your Gmail), adds events to your Google Calendar, converts time zones and searches the web. Every morning it sends a briefing with the weather, your calendar, unread email, job emails, today's reminders and follow-ups, and every Sunday a job-hunt report. Anything that deletes, cancels or creates an event waits for your "yes" before it runs.

It runs on your own machine (an old laptop is enough) or a free Oracle Cloud VM, on free tiers: Gemini's free API quota for the model, Telegram for the chat, and Postgres in Docker for memory.

```mermaid
flowchart LR
  APP[Mobile app<br/>chat, Today, inbox] -- HTTPS /friday --> API[App API<br/>Job Hunt login token]
  API --> AG
  NT[Notifier] -- FCM push --> APP
  TG[Telegram] -- long polling --> CH[Telegram channel<br/>allow list, commands, voice]
  CH --> AG[Agent loop<br/>persona + history + tools]
  AG <--> LLM[Gemini<br/>function calling]
  AG --> GATE{Risky tool?}
  GATE -- yes --> ASK[Ask: ya / tidak]
  GATE -- no --> TOOLS[Tools]
  AG <--> DB[(Postgres<br/>messages, facts, settings,<br/>reminders, notes, jobs)]
  TOOLS --> W[Open-Meteo weather]
  TOOLS --> GC[Google Calendar + Gmail<br/>read-only]
  TOOLS --> WS[Gemini + Google Search<br/>grounding]
  TOOLS --> DB
  CRON[06:00 briefing] --> AG
  RD[Reminder dispatcher<br/>every 20 s] --> DB
  RD --> CH
  AG --> TTS[Gemini TTS + ffmpeg] --> CH
```

## What it does today

- **Chat in persona.** Friday is calm, brief and dryly witty, and replies in the language you write in. `/name` renames it and `/callme` changes how it addresses you, both stored in the database.
- **Memory.** It keeps recent conversation history per chat, plus long-term facts ("remember that I prefer short answers"). Saved facts go into every prompt.
- **Voice notes.** Telegram voice notes go straight to Gemini as audio, so there's no separate speech-to-text service to run.
- **Voice replies.** A voice note gets a voice note back (Gemini text-to-speech, converted to OGG/Opus with ffmpeg), captioned with the text. `/voice always` makes every reply spoken, and `/voice off` makes every reply text. You can also just ask ("answer by voice"): the model has `reply_with_voice` and `set_reply_mode` tools. If speech fails, the text still arrives.
- **Morning briefing.** Every day at `BRIEFING_TIME` (06:00), Friday sends today's weather from Open-Meteo (conditions, temperature, chance of rain and the rainy hours), today's Google Calendar events, the number of unread primary emails from the last day with their senders, today's reminders and any job-application follow-ups that are due, written in its own voice. If the model quota is used up, it sends a plain template instead. Send `/morning` to get it now.
- **Weather and calendar in chat.** Ask "will it rain tomorrow?" or "what's on my calendar today?" and the model calls `get_weather` or `get_calendar_events`.
- **Reminders.** "Remind me at 3pm to call the bank", "every weekday at 8 remind me about stand-up", "in 20 minutes". The model turns the request into a local wall-clock time (the exact local time is in its prompt) and calls `set_reminder`; times in the past or that can't be read go back to it as errors. A dispatcher checks every 20 seconds and sends due reminders to the chat they were set in. Repeats (daily, weekdays, weekly) keep the same wall-clock time, and occurrences missed while the laptop was off are sent once, marked as late, not ten times. `/reminders` lists them.
- **Notes.** "Note: the Taiwan Gold Card needs ..." is saved with `save_note` and found later with `search_notes` (every word must match). Unlike facts, notes are looked up on demand instead of going into every prompt. `/notes` shows the latest.
- **Job-application tracker.** Mention that you applied somewhere, got a test, an interview, an offer or a rejection, and Friday keeps a tracker up to date: company, role, status, link, applied date, next step and its due date. `/jobs` lists the open ones, and due next steps appear in the morning briefing.
- **Shared with the Job Hunt app.** Set `JOBHUNT_API_URL` and Friday reads and writes applications through the job tracker backend of [friday-app](https://github.com/kelepin13/friday-app) (a separate NestJS + Flutter project), so Telegram and the mobile app show the same list. Without it, jobs stay in Friday's own table.
- **Job emails.** Every morning (and on request with `check_job_emails`) Friday scans Gmail for rejections, interview invites, coding tests, offers and "application received" emails in English, German, Dutch, Polish, Portuguese and Indonesian, matches them to tracked applications, and asks before changing anything: "Nordwave sent a rejection. Mark it as rejected?" It never moves an application backwards.
- **Weekly job-hunt report.** Every Sunday at 19:00 (configurable), or with `/weekly`: applications sent this week, open ones, interviews, offers and rejections, follow-ups due next week, applications with no news for 3+ weeks, and one goal for next week.
- **Time zones.** `convert_time` ("11:30 Sydney time in Jakarta?") and `find_meeting_time` ("when can I call someone in Sydney and someone in Amsterdam?") handle daylight saving, so the model never does time-zone arithmetic in its head.
- **Calendar events.** "Put my call with Catherine on Monday, 11:30 Sydney time, with a Meet link" becomes `create_calendar_event`, shown in your own time zone, and created only after you reply "yes". Invited guests get Google's normal email invitation.
- **Gmail (read-only).** "Any email from HENNGE?" uses Gmail search syntax through `get_emails`; `read_email` opens one to summarise it. Friday cannot send, delete or mark email.
- **Web search.** `web_search` makes a separate Gemini call with Google Search grounding and hands the answer and its sources back to the main loop, so Friday can answer about prices, news or anything recent.
- **Tools with a confirmation gate.** The model calls tools (time, time zones, weather, calendar, Gmail, web search, facts, reminders, notes, job applications, voice). Anything that deletes, cancels or creates something others can see (`forget_fact`, `cancel_reminder`, `delete_note`, `delete_job_application`, `create_calendar_event`) is parked in `pending_actions` and runs only after you reply "yes". Any other reply cancels it.
- **Only you.** Updates from Telegram users not in `TELEGRAM_ALLOWED_USER_IDS` are ignored silently. Until an ID is configured, Friday only tells the sender their own ID, so you can finish setup.

### Design notes

- **Provider-neutral LLM layer** (`src/llm/llm.types.ts`). Gemini is one implementation; Claude or OpenAI can implement the same `generate()` without touching the agent.
- **Thought signatures are preserved.** Gemini attaches signatures to tool calls that must be sent back unchanged. The agent keeps the provider's raw model turn and replays it verbatim inside a tool loop.
- **Arguments are validated before anything runs.** Each tool has a zod schema. Invalid arguments or an unknown tool go back to the model as a tool error instead of crashing the loop.
- **Only visible text is stored as history.** Tool chatter stays inside a single turn, which keeps prompts small on a free quota.
- **Plain SQL migrations** (`migrations/*.sql`), applied at startup under an advisory lock. There are no ORM binaries to download, which matters on a modest Windows box.
- **No public server.** Telegram long polling needs only outbound connections, so there's no port to open and no domain or tunnel. The only listener is the Google login callback, bound to `127.0.0.1`.
- **Google OAuth without SDK weight.** It's a "Desktop app" loopback flow with PKCE and read-only Calendar and Gmail scopes, asked for in one login. Friday records which scopes you actually granted, so if you untick Gmail, the calendar keeps working and Gmail tools say how to grant it. The refresh token is stored encrypted with AES-256-GCM (`FRIDAY_SECRET`). If you log in on your phone, where `127.0.0.1` doesn't load, paste the redirect URL into the chat. The callback page escapes everything it echoes.
- **Scheduled jobs never crash the bot.** The daily job catches its own errors, and each data source (weather, calendar, Gmail, model) fails independently, so the briefing still goes out with whatever is available.
- **Reminders are claimed atomically.** The dispatcher takes due rows with `SELECT … FOR UPDATE SKIP LOCKED` and moves repeating ones forward in the same transaction, so two running copies never send the same reminder twice. A one-off reminder that fails to send (Telegram down) is queued again a minute later, for up to a day.
- **Web search is a separate call.** Gemini does not mix its built-in Google Search tool with function calling in one request, so search is wrapped as an ordinary tool that runs its own grounded request.

## Run it on Windows (Docker Desktop)

You need Windows 10/11 with 8 GB RAM or more.

1. **Install Docker Desktop** from docker.com. Accept the WSL 2 option and restart when asked.
2. **Create the bot.** In Telegram, open **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`, and copy the token.
3. **Get a Gemini API key** at <https://aistudio.google.com/apikey> (free).
4. **Get the code** and create your config:
   ```powershell
   git clone https://github.com/kelepin13/friday.git
   cd friday
   copy .env.example .env
   notepad .env
   ```
   Fill in `TELEGRAM_BOT_TOKEN` and `GEMINI_API_KEY`, and set `POSTGRES_PASSWORD` to any password. Leave `TELEGRAM_ALLOWED_USER_IDS` empty for now.
5. **Start it:**
   ```powershell
   docker compose up -d --build
   docker compose logs -f friday
   ```
   Wait for `Telegram bot @yourbot is listening`.
6. **Lock it to you.** Message your bot. It replies with your Telegram user ID. Put that ID in `TELEGRAM_ALLOWED_USER_IDS` in `.env`, then run:
   ```powershell
   docker compose up -d
   ```
7. Say hi, or send a voice note.

### Connect Google Calendar and Gmail (optional, free)

A step-by-step guide with screenshots-level detail is in [docs/google-setup.md](docs/google-setup.md).

1. Go to <https://console.cloud.google.com>, create a project (e.g. "Friday"), and enable the **Google Calendar API** and the **Gmail API** (APIs & Services → Library).
2. Open **Google Auth Platform** (OAuth consent screen) → Get started. Name the app "Friday", choose your email, set Audience to **External**, and create it.
3. Under **Audience**, click **Publish app**. While an app is in "Testing", Google expires its refresh tokens after 7 days. Published personal apps keep working, and you'll just see an "unverified app" warning when you log in.
4. Under **Clients**, choose Create client → **Desktop app** → name it "Friday". Copy the Client ID and secret into `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Set `FRIDAY_SECRET` to a long random string. In PowerShell: `[guid]::NewGuid().ToString() + [guid]::NewGuid().ToString()`.
6. Run `docker compose up -d`, then send `/google` to Friday and open the link **in a browser on the laptop**. On the consent page, tick both boxes (Calendar and Gmail). After you approve, the page says "Google connected". If you opened it on your phone, copy the failed page's full address (`http://127.0.0.1:8085/...`) and send it to Friday.

With `CALENDAR_WRITE=on` (the default) Google asks for "View and edit events on all your calendars" so Friday can add events; each one still needs your "yes". Set `CALENDAR_WRITE=off` for read-only access. If you connected before this existed, send `/google_disconnect` and then `/google` once.

`/google_disconnect` disconnects and revokes the access. Set `GMAIL=off` to connect the calendar only. If you connected before Gmail support existed, send `/google_disconnect` and then `/google` once to add it.

### Keep it running 24/7

**On a free cloud server (recommended):** [docs/deploy-oracle.md](docs/deploy-oracle.md) runs Friday on an Oracle Cloud "Always Free" VM with one script, so reminders and briefings arrive even when your laptop is off.

**On your laptop:**

- Docker Desktop → Settings → General → turn on **Start Docker Desktop when you sign in**. Both containers have `restart: unless-stopped`, so they come back after a reboot.
- Windows → Power settings → set **Sleep: Never** while plugged in, and set closing the lid to **Do nothing**.
- Windows Update can restart the laptop. Set active hours, or check the logs after an update.

### Everyday commands

| Command | What it does |
|---|---|
| `/help` | What Friday can do |
| `/morning` | Morning briefing now (weather, calendar, email, reminders, follow-ups) |
| `/reminders` | Upcoming reminders |
| `/notes` | Latest notes |
| `/jobs` | Open job applications and their next steps |
| `/weekly` | Weekly job-hunt report now |
| `/voice auto` / `always` / `off` | Voice replies: match your message / always / never |
| `/google`, `/google_disconnect` | Connect or disconnect Google Calendar and Gmail |
| `/name Karen` | Rename the assistant |
| `/callme Pin` | Change how it addresses you |
| `/memory` | List the facts it remembers |
| `/reset` | Start a fresh conversation (facts stay) |

The Indonesian names (`/pagi`, `/pengingat`, `/catatan`, `/lamaran`, `/mingguan`, `/suara`, `/nama`, `/panggil`, `/ingatan`, `/lupa`, `/google_putus`) work too, whatever `LANGUAGE` is set to. Set `LANGUAGE=id` to make Friday speak Indonesian; all fixed phrases live in `src/i18n/messages.ts`.

Day-to-day operations:

```powershell
docker compose logs -f friday        # watch what it is doing
git pull; docker compose up -d --build   # update
docker compose down                  # stop (memory is kept in the friday-db volume)
```

## Mobile app and push notifications

The Friday app ([kelepin13/friday-app](https://github.com/kelepin13/friday-app), Flutter + NestJS) is Friday's home on your phone, with a job tracker built in: a **Today** tab (weather, schedule, inbox, reminders, follow-ups, and replies from companies with a one-tap "mark as rejected/interview" button), a **Friday** chat tab with voice messages, and a notification inbox. The morning briefing, reminders, the weekly report and new job emails arrive as push notifications.

- The app signs in to the Job Hunt API; Friday accepts the same login token (`APP_JWT_SECRET` = the Job Hunt `JWT_SECRET`), and only for `APP_OWNER_EMAIL`.
- Friday's app API runs on `APP_PORT` (8080) under `/friday`; on a server, Caddy puts both behind one HTTPS address. See [docs/deploy-oracle.md](docs/deploy-oracle.md).
- Push uses Firebase Cloud Messaging (free). Without `FIREBASE_SERVICE_ACCOUNT`, notifications still collect in the app's inbox. Setup: [docs/push-notifications.md](docs/push-notifications.md).
- Telegram becomes optional: leave `TELEGRAM_BOT_TOKEN` empty to use only the app. With both on, the briefing and weekly report go to both, and each reminder goes back to where you set it.
- Friday checks Gmail every 30 minutes and pushes each new rejection, interview invite, assessment or offer once.

## Configuration

All settings are in `.env` (see `.env.example`). The app refuses to start with a list of anything missing.

| Variable | Default | Notes |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | required | From @BotFather |
| `TELEGRAM_ALLOWED_USER_IDS` | empty | Comma-separated numeric IDs. Empty means setup mode |
| `GEMINI_API_KEY` | required | Free key from Google AI Studio |
| `GEMINI_MODEL` | `gemini-flash-latest` | An alias that follows Google's current Flash model. Pin a specific model ID if you prefer |
| `GEMINI_FALLBACK_MODEL` | `gemini-flash-lite-latest` | Used when the main model is overloaded (503) or out of quota (429). Empty = none |
| `GEMINI_THINKING` | `low` | How much Gemini thinks before answering. `low` is fastest; `medium`/`high` for harder questions; `default` = the model's own setting |
| `GEMINI_COOLDOWN_MINUTES` | `15` | After the main model fails, the model that last answered is used directly for this long, then the main model is tried again |
| `LANGUAGE` | `en` | `en`: Friday always speaks English. `id`: Indonesian (and replies in the user's language) |
| `ASSISTANT_NAME` / `USER_TITLE` | `Friday` / `Boss` | Starting values. `/name` and `/callme` override them |
| `TIMEZONE` | `Asia/Jakarta` | Used for dates in the prompt and the time tool |
| `HISTORY_LIMIT` | `20` | Past messages sent with each request |
| `GEMINI_TTS_MODEL` / `GEMINI_TTS_VOICE` | `gemini-3.8-flash-tts` / `Kore` | Voice replies. Other voices: Despina, Charon, Sulafat… |
| `BRIEFING_TIME` | `06:00` | Daily briefing time, in `TIMEZONE` |
| `WEATHER_PLACE`, `WEATHER_LAT`, `WEATHER_LON` | Tangerang Selatan | Where the forecast is for |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `FRIDAY_SECRET` | empty | Google Calendar and Gmail; leave empty to skip |
| `GMAIL` | `on` | `off` asks Google for calendar access only |
| `CALENDAR_WRITE` | `on` | Permission to create calendar events (each one confirmed). `off` = read-only |
| `WEEKLY_REPORT`, `WEEKLY_REPORT_DAY`, `WEEKLY_REPORT_TIME` | `on`, `sun`, `19:00` | Weekly job-hunt report |
| `JOBHUNT_API_URL`, `JOBHUNT_EMAIL`, `JOBHUNT_PASSWORD` | empty | Store jobs in the Job Hunt app's backend instead of Friday's table |
| `WEB_SEARCH` | `on` | `off` removes the `web_search` tool |
| `OAUTH_PORT` | `8085` | Local port for the Google login callback |

**Free-tier note:** whether the TTS model and Google Search grounding are on your free quota can change (grounding has its own daily limit); if speech fails, Friday logs it and replies in text. On Gemini's free tier, Google may use prompts to improve its products, and there are per-minute and per-day request limits. When the quota runs out, Friday tells you so instead of failing silently. Don't send it anything you wouldn't put in a Google search.

## Development

You need Node 22 and a Postgres for the store tests.

```bash
npm install
npm run typecheck
npm test                                   # store tests are skipped without a database
TEST_DATABASE_URL=postgresql://user@localhost:5432/friday_test npm test
npm run dev                                # needs .env with a reachable DATABASE_URL
```

The tests (about 180) cover:
- the agent loop with a scripted fake LLM: tool calls, raw-turn replay, invalid arguments, unknown tools, the step limit, quota errors and voice input
- every branch of the confirmation gate
- the Gemini mapping
- config validation
- the Postgres store against a real database
- the Telegram channel end to end, with grammY handling real updates and the Bot API intercepted: allow list, setup mode, commands, voice in and voice out, the text fallback, `/morning` and the Google login paste
- real ffmpeg conversions from PCM and WAV to Opus, checked with ffprobe
- Google OAuth: PKCE, state reuse, encrypted storage, refresh, revocation
- calendar time zones, the weather mapping and rainy-hour ranges
- the briefing and its template fallback (with email, reminders and follow-ups), the 06:00 WIB schedule, and the callback server, including HTML escaping
- reminders: local-time parsing across time zones and DST, daily/weekday/weekly repeats, missed occurrences, late notes, send failures, and two instances claiming at once against real Postgres
- notes and the job tracker: word search with literal `%` and `_`, partial updates, date validation, follow-up filters, confirmation before deleting
- Gmail: scopes granted or unticked, metadata search, plain-text and HTML bodies, a 403 explained in plain words; web search: the grounded request and its sources
- job emails: classification in six languages, matching by company name, sender domain or a distinctive word, and forward-only status suggestions
- the Job Hunt API store: field and status mapping, login and re-login on expiry, follow-up filters, unknown ids
- time zones: conversions across DST and midnight, meeting slots inside everyone's working hours
- calendar events: confirmation, the zone the event is written in, the Meet link, and the request sent to Google
- the weekly report: the week's numbers, quiet applications, and its template fallback

CI runs all of them against a Postgres service, then builds the Docker image.

```
src/
  main.ts                    validates .env, then boots Nest (no HTTP server)
  app.module.ts              wiring + startup (migrations, then Telegram)
  agent/agent.service.ts     tool loop, confirmation gate, history
  agent/persona.ts           system prompt (name, form of address, facts, date)
  agent/tools/               tool definitions with zod-validated arguments
  llm/                       provider-neutral types + Gemini implementation
  memory/                    MemoryStore interface, Postgres store, migrator
  channels/telegram/         grammY adapter + pure helpers
  briefing/                  morning briefing, weekly job-hunt report, schedulers
  jobs/                      job store (own table or Job Hunt API), job-email scanner
  integrations/weather.ts    Open-Meteo forecast
  integrations/google/       OAuth (PKCE), Calendar, Gmail, login callback server
  integrations/web-search.ts grounded Google Search through Gemini
  reminders/                 local-time helpers, repeats, the 20-second dispatcher
  voice/                     Gemini TTS, ffmpeg to OGG/Opus, speech text cleanup
  security/secret-box.ts     AES-256-GCM for stored tokens
migrations/                  plain SQL, applied in order at startup
```

## Roadmap

1. ~~Core + Telegram~~
2. ~~Voice replies, morning briefing, weather, Google Calendar (read-only)~~
3. ~~Reminders, notes, Gmail (read-only), web search, job-application tracker~~
4. ~~Calendar events (with confirmation), time zones, job emails, weekly report, Job Hunt app sync, cloud deployment~~ (this release)
5. GitHub CI status for my repos, pgvector search over notes, a second LLM provider as fallback
6. Android companion app (Flutter): push-to-talk, push notifications, alarms, reading notifications
7. WhatsApp as a second channel, after re-checking Meta's 2026 policy on AI assistants

## License

MIT
