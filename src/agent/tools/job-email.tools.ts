import { z } from 'zod';
import { GoogleAuthError } from '../../integrations/google/google-account';
import { scanJobEmails } from '../../jobs/job-emails';
import { defineTool, jobsOf, Tool } from './tool';

export const checkJobEmails = defineTool({
  spec: {
    name: 'check_job_emails',
    description:
      'Find recent emails about job applications (rejections, interview invites, tests, offers, "application received") and match them ' +
      'to tracked applications. Read-only. When a finding has suggested_status, tell the user and ask before calling update_job_application. ' +
      'For an unmatched one, offer to add it with add_job_application.',
    parameters: {
      type: 'object',
      properties: { days: { type: 'integer', description: 'How many days back to look (1–30). Default 3.' } },
    },
  },
  args: z.object({ days: z.coerce.number().int().min(1).max(30).default(3) }),
  async run({ days }, ctx) {
    if (!ctx.mail) return { error: 'Gmail is not set up.' };
    try {
      if (!(await ctx.mail.isReady())) return { error: 'Gmail is not connected yet. The user can send /google.' };
      return { findings: await scanJobEmails(ctx.mail, jobsOf(ctx), days) };
    } catch (err) {
      return { error: err instanceof GoogleAuthError ? err.message : `Gmail unavailable: ${(err as Error).message}` };
    }
  },
});

export const JOB_EMAIL_TOOLS: Tool[] = [checkJobEmails];
