import { Messages } from '../i18n/messages';
import { MemoryStore } from '../memory/memory.store';
import { nextDue } from './time';

/** A reminder this many minutes past due gets a "sent late" note (Friday was off or asleep). */
const LATE_AFTER_MS = 5 * 60_000;
/** A one-off reminder that could not be sent is retried every minute for up to a day. */
const RETRY_FOR_MS = 24 * 3_600_000;

export interface DispatcherOptions {
  store: MemoryStore;
  send: (chatId: string, text: string) => Promise<void>;
  timezone: string;
  messages: Messages;
  intervalMs?: number;
  now?: () => Date;
  log?: (msg: string) => void;
}

/** Checks for due reminders every few seconds and sends them. Repeating ones are moved to their next time. */
export class ReminderDispatcher {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly now: () => Date;
  private readonly log: (msg: string) => void;

  constructor(private readonly o: DispatcherOptions) {
    this.now = o.now ?? (() => new Date());
    this.log = o.log ?? (() => {});
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.o.intervalMs ?? 20_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass. Returns how many reminders were sent. Never throws. */
  async tick(): Promise<number> {
    if (this.running) return 0; // a slow send must not overlap the next pass
    this.running = true;
    let sent = 0;
    try {
      const now = this.now();
      const due = await this.o.store.claimDueReminders(now, (r) => nextDue(r.dueAt, r.repeat, now, this.o.timezone));
      for (const r of due) {
        const late = now.getTime() - r.dueAt.getTime() > LATE_AFTER_MS;
        try {
          await this.o.send(r.chatId, this.o.messages.reminderMessage(r.text, late));
          sent++;
        } catch (err) {
          this.log(`Reminder #${r.id} could not be sent: ${(err as Error).message}`);
          // Repeating ones come round again by themselves; a one-off would be lost, so queue it again.
          if (r.repeat === 'none' && now.getTime() - r.dueAt.getTime() < RETRY_FOR_MS) {
            await this.o.store
              .addReminder({ chatId: r.chatId, text: r.text, dueAt: new Date(now.getTime() + 60_000), repeat: 'none' })
              .catch(() => {});
          }
        }
      }
    } catch (err) {
      this.log(`Reminder check failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
    return sent;
  }
}
