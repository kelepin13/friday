import { MailProvider } from '../integrations/google/gmail';
import { Messages } from '../i18n/messages';
import { scanJobEmails } from '../jobs/job-emails';
import { JobStore } from '../jobs/job-store';
import { AppStore } from './app-store';
import { AppPush } from './notifier';

/**
 * Checks Gmail every half hour for new job emails and pushes each one once
 * ("Nordwave: rejection – tap to mark it as rejected"). Emails older than when Friday started are
 * remembered without a push, so the first run doesn't flood the phone.
 */
export class JobEmailWatcher {
  private readonly startedAt: number;

  constructor(
    private readonly mail: MailProvider,
    private readonly jobs: JobStore,
    private readonly store: AppStore,
    private readonly push: AppPush,
    private readonly messages: Messages,
    private readonly now: () => number = Date.now,
    private readonly log: (msg: string) => void = () => {},
  ) {
    this.startedAt = now();
  }

  /** Returns how many notifications were sent. */
  async check(): Promise<number> {
    if (!(await this.mail.isReady())) return 0;
    const findings = await scanJobEmails(this.mail, this.jobs, 2);
    let sent = 0;
    for (const f of findings.reverse()) {
      if (!(await this.store.markEmailSeen(f.email_id))) continue;
      const at = Date.parse(f.date);
      if (Number.isFinite(at) && at < this.startedAt - 2 * 3_600_000) continue; // older than Friday's start: remember quietly
      const who = f.application?.company ?? f.from.replace(/\s*<[^>]+>\s*$/, '').replace(/"/g, '');
      const m = this.messages;
      await this.push.push('job_email', m.jobEmailPushBody(f.subject, f.suggested_status ? m.jobStatusLabel[f.suggested_status] : null), {
        title: m.jobEmailPushTitle(who, m.jobEmailKindLabel[f.kind]),
        data: {
          email_id: f.email_id,
          email_kind: f.kind,
          ...(f.application ? { application_id: String(f.application.id) } : {}),
          ...(f.suggested_status ? { suggested_status: f.suggested_status } : {}),
        },
      });
      sent++;
    }
    if (sent) this.log(`Pushed ${sent} new job email(s)`);
    return sent;
  }
}
