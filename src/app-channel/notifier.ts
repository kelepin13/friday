import { Messages } from '../i18n/messages';
import { AppNotification, AppStore, NotificationKind } from './app-store';
import { PushSender } from './fcm';

/** The chat id the mobile app uses for its conversation (history, reminders, confirmations). */
export const APP_CHAT_ID = 'app';

export interface TelegramTarget {
  readonly ownerChatId: string | null;
  notify(chatId: string, text: string): Promise<void>;
}

/** Stores a notification in the app inbox and pushes it to every registered phone. */
export class AppPush {
  constructor(
    private readonly store: AppStore,
    private readonly sender: PushSender | null,
    private readonly messages: Messages,
    private readonly log: (msg: string) => void = () => {},
  ) {}

  async push(kind: NotificationKind, body: string, opts: { title?: string; data?: Record<string, string> } = {}): Promise<AppNotification> {
    const title = opts.title ?? this.messages.appTitle[kind];
    const saved = await this.store.addNotification({ kind, title, body, data: opts.data ?? {} });
    if (this.sender) {
      try {
        const devices = await this.store.listDevices();
        const invalid = await this.sender.send(
          devices.map((d) => d.token),
          { title, body, data: { ...opts.data, kind, notification_id: String(saved.id) } },
        );
        for (const token of invalid) await this.store.removeDevice(token);
      } catch (err) {
        this.log(`Push failed: ${(err as Error).message}`); // the notification is still in the app inbox
      }
    }
    return saved;
  }
}

/**
 * Where Friday's own messages go. Messages for the app chat go to the app; Telegram chats get Telegram.
 * Owner-wide messages (briefing, weekly report, notices) go to every channel that is on.
 */
export class Notifier {
  constructor(
    private readonly telegram: TelegramTarget | null,
    private readonly app: AppPush | null,
  ) {}

  /** The chat whose history the briefing and weekly report are written into. */
  get ownerChatId(): string | null {
    return this.app ? APP_CHAT_ID : (this.telegram?.ownerChatId ?? null);
  }

  async notify(chatId: string, text: string, kind: NotificationKind = 'system'): Promise<void> {
    if (chatId === APP_CHAT_ID) {
      if (this.app) await this.app.push(kind, text);
      return;
    }
    await this.telegram?.notify(chatId, text);
  }

  async notifyOwner(text: string, kind: NotificationKind = 'system'): Promise<void> {
    const sends: Promise<unknown>[] = [];
    if (this.app) sends.push(this.app.push(kind, text));
    if (this.telegram?.ownerChatId) sends.push(this.telegram.notify(this.telegram.ownerChatId, text));
    const results = await Promise.allSettled(sends);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed && results.every((r) => r.status === 'rejected')) throw failed.reason;
  }
}
