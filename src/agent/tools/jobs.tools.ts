import { z } from 'zod';
import { localDate } from '../../integrations/google/calendar';
import { JOB_STATUSES, JobApplication, JobFields } from '../../memory/memory.store';
import { defineTool, jobsOf, Tool } from './tool';

const date = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');
const optText = (max: number) => z.string().trim().max(max).optional();

const fieldProps = {
  company: { type: 'string' },
  role: { type: 'string', description: 'Job title.' },
  status: { type: 'string', enum: [...JOB_STATUSES] },
  location: { type: 'string', description: 'City/country or "Remote".' },
  url: { type: 'string', description: 'Posting or application link.' },
  applied_on: { type: 'string', description: 'YYYY-MM-DD' },
  next_action: { type: 'string', description: 'What to do next, e.g. "follow up with recruiter", "coding test".' },
  next_action_on: { type: 'string', description: 'YYYY-MM-DD when the next action is due.' },
  notes: { type: 'string' },
};

/** Integer ids (Friday's table) or UUIDs (Job Hunt API). */
const jobId = z.union([z.number().int().positive(), z.string().trim().min(1).max(64)]);
const idParam = { type: 'string', description: 'Application id from list_job_applications.' };

const fields = z.object({
  company: z.string().trim().min(1).max(200),
  role: z.string().trim().min(1).max(200),
  status: z.enum(JOB_STATUSES).default('applied'),
  location: optText(200),
  url: optText(1000),
  applied_on: date.optional(),
  next_action: optText(500),
  next_action_on: date.optional(),
  notes: optText(2000),
});

type Args = z.infer<typeof fields>;

function toFields(a: Partial<Args>): Partial<JobFields> {
  return {
    company: a.company,
    role: a.role,
    status: a.status,
    location: a.location,
    url: a.url,
    appliedOn: a.applied_on,
    nextAction: a.next_action,
    nextActionOn: a.next_action_on,
    notes: a.notes,
  };
}

const view = (j: JobApplication) => ({
  id: j.id,
  company: j.company,
  role: j.role,
  status: j.status,
  location: j.location,
  url: j.url,
  applied_on: j.appliedOn,
  next_action: j.nextAction,
  next_action_on: j.nextActionOn,
  notes: j.notes,
});

export const addJobApplication = defineTool({
  spec: {
    name: 'add_job_application',
    description:
      'Start tracking a job application (or a job the user wants to apply to: status "wishlist"). ' +
      'Check list_job_applications first so the same job is not added twice.',
    parameters: { type: 'object', properties: fieldProps, required: ['company', 'role'] },
  },
  args: fields,
  async run(args, ctx) {
    const { now, timezone } = ctx;
    const f = toFields(args);
    const job = await jobsOf(ctx).addJob({
      company: args.company,
      role: args.role,
      status: args.status,
      location: f.location ?? null,
      url: f.url ?? null,
      appliedOn: f.appliedOn ?? (args.status === 'wishlist' ? null : localDate(now(), timezone)),
      nextAction: f.nextAction ?? null,
      nextActionOn: f.nextActionOn ?? null,
      notes: f.notes ?? null,
    });
    return { saved: true, application: view(job) };
  },
});

export const updateJobApplication = defineTool({
  spec: {
    name: 'update_job_application',
    description:
      'Change a tracked application: new status (e.g. screening, interviewing, rejected, ghosted), next step and its date, notes. ' +
      'Only send the fields that change. Notes replace the old notes, so include anything worth keeping.',
    parameters: { type: 'object', properties: { id: idParam, ...fieldProps }, required: ['id'] },
  },
  args: fields.partial().extend({ id: jobId }),
  async run({ id, ...rest }, ctx) {
    const job = await jobsOf(ctx).updateJob(id, toFields(rest));
    return job ? { saved: true, application: view(job) } : { error: `No application #${id}` };
  },
});

export const listJobApplications = defineTool({
  spec: {
    name: 'list_job_applications',
    description: 'List tracked job applications. By default only open ones (wishlist, applied, screening, interviewing, offer).',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: [...JOB_STATUSES] },
        search: { type: 'string', description: 'Part of a company name or job title.' },
        include_closed: { type: 'boolean', description: 'Also show rejected and withdrawn ones.' },
      },
    },
  },
  args: z.object({ status: z.enum(JOB_STATUSES).optional(), search: z.string().trim().optional(), include_closed: z.boolean().default(false) }),
  async run({ status, search, include_closed }, ctx) {
    const jobs = await jobsOf(ctx).listJobs({ status, search: search || undefined, openOnly: !include_closed && !status });
    return { applications: jobs.map(view) };
  },
});

export const deleteJobApplication = defineTool({
  spec: {
    name: 'delete_job_application',
    description: 'Stop tracking an application entirely. Prefer update_job_application with status rejected or withdrawn to keep the history.',
    parameters: { type: 'object', properties: { id: idParam }, required: ['id'] },
  },
  args: z.object({ id: jobId }),
  requiresConfirmation: true,
  async describe({ id }, ctx) {
    const j = await jobsOf(ctx).getJob(id);
    return ctx.messages.deleteJobDescribe(id, j?.company ?? '?', j?.role ?? '?');
  },
  async run({ id }, ctx) {
    return { found: await jobsOf(ctx).deleteJob(id), id };
  },
});

export const JOB_TOOLS: Tool[] = [addJobApplication, updateJobApplication, listJobApplications, deleteJobApplication];
