import { Cron } from 'croner';

/** Runs `job` every day at HH:MM in `timezone`. Errors are logged, never thrown, so one bad morning doesn't stop the next. */
export function scheduleDaily(time: string, timezone: string, job: () => Promise<void>, log: (msg: string) => void): Cron {
  const [hour, minute] = time.split(':').map(Number);
  const cron = new Cron(`${minute} ${hour} * * *`, { timezone, protect: true }, async () => {
    try {
      await job();
    } catch (err) {
      log(`Scheduled job failed: ${(err as Error).message}`);
    }
  });
  log(`Morning briefing scheduled for ${time} ${timezone} (next: ${cron.nextRun()?.toISOString()})`);
  return cron;
}

const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 } as const;
export type WeekDay = keyof typeof DAYS;

/** Runs `job` every week on `day` at HH:MM in `timezone`. Errors are logged, never thrown. */
export function scheduleWeekly(day: WeekDay, time: string, timezone: string, job: () => Promise<void>, log: (msg: string) => void): Cron {
  const [hour, minute] = time.split(':').map(Number);
  const cron = new Cron(`${minute} ${hour} * * ${DAYS[day]}`, { timezone, protect: true }, async () => {
    try {
      await job();
    } catch (err) {
      log(`Weekly job failed: ${(err as Error).message}`);
    }
  });
  log(`Weekly report scheduled for ${day} ${time} ${timezone} (next: ${cron.nextRun()?.toISOString()})`);
  return cron;
}
