import { EmailSummary, MailProvider } from '../integrations/google/gmail';
import { JobApplication, JobStatus, OPEN_JOB_STATUSES } from '../memory/memory.store';
import { JobStore } from './job-store';

export type JobEmailKind = 'rejection' | 'interview' | 'assessment' | 'offer' | 'received';

/**
 * Keyword rules, checked in this order (a rejection that mentions "interview" is still a rejection).
 * English, German, Dutch, Polish, Portuguese and Indonesian phrases, since those are the markets being applied to.
 */
const RULES: Array<{ kind: JobEmailKind; patterns: RegExp[] }> = [
  {
    kind: 'rejection',
    patterns: [
      /unfortunately/, /regret to inform/, /not (be )?(moving|proceeding|progressing) forward/, /decided (not )?to (move|proceed|pursue) (forward )?with other/,
      /(other|another) candidates?/, /not (been )?selected/, /position has been filled/, /will not be (taking|moving) your application/,
      /leider/, /absage/, /nicht weiter berücksichtigen/, /helaas/, /afwijzing/, /niestety/, /infelizmente/, /mohon maaf.*(belum|tidak) (lolos|dapat)/,
    ],
  },
  {
    kind: 'offer',
    patterns: [/offer letter/, /pleased to (offer|extend)/, /job offer/, /arbeitsvertrag/, /stellenangebot für sie/, /aanbod/, /oferta pracy/, /surat penawaran/],
  },
  {
    kind: 'assessment',
    patterns: [/coding (challenge|test|exercise|assessment)/, /take[- ]home/, /technical (test|assessment)/, /online assessment/, /hackerrank/, /codility/, /codesignal/, /testgorilla/, /skills? test/],
  },
  {
    kind: 'interview',
    patterns: [
      /interview/, /schedule (a|an|your) (call|chat|meeting)/, /your availability/, /book a (time|slot)/, /calendly\.com/,
      /next (step|round|stage)/, /vorstellungsgespräch/, /kennenlerngespräch/, /sollicitatiegesprek/, /rozmow[ay] kwalifikacyjn/, /entrevista/, /wawancara/,
    ],
  },
  {
    kind: 'received',
    patterns: [
      /thank you for (your )?(applying|application|interest)/, /application (has been )?received/, /we('ve| have) received your application/,
      /eingangsbestätigung/, /bewerbung (ist )?eingegangen/, /bedankt voor je sollicitatie/, /dziękujemy za aplikację/, /lamaran (anda|kamu) (telah )?kami terima/,
    ],
  },
];

/** What a tracked application's status should become after this kind of email (null: no change suggested). */
const SUGGESTED: Record<JobEmailKind, JobStatus | null> = {
  rejection: 'rejected',
  offer: 'offer',
  interview: 'interviewing',
  assessment: 'interviewing',
  received: null,
};
/** Order of progress, so an older "received" email never moves an interview back to "applied". */
const RANK: Record<JobStatus, number> = { wishlist: 0, applied: 1, screening: 2, interviewing: 3, offer: 4, rejected: 5, ghosted: 5, withdrawn: 5 };

export function classifyJobEmail(e: Pick<EmailSummary, 'subject' | 'snippet'>): JobEmailKind | null {
  const text = `${e.subject}\n${e.snippet}`.toLowerCase();
  return RULES.find((r) => r.patterns.some((p) => p.test(text)))?.kind ?? null;
}

const normalize = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
const STOP = new Set(['the', 'and', 'group', 'gmbh', 'bv', 'b v', 'inc', 'ltd', 'llc', 'pt', 'tbk', 'sa', 'sp z o o', 'ag', 'se', 'company', 'technologies', 'technology', 'digital', 'solutions']);

/** The tracked application this email is about: company name (or its main word) in the sender, subject or text. */
export function matchJob(e: Pick<EmailSummary, 'from' | 'subject' | 'snippet'>, jobs: JobApplication[]): JobApplication | null {
  const haystack = ` ${normalize(`${e.from} ${e.subject} ${e.snippet}`)} `;
  const domain = normalize((/@([^>\s]+)/.exec(e.from)?.[1] ?? '').split('.').slice(0, -1).join(' '));
  let best: { job: JobApplication; score: number } | null = null;
  for (const job of jobs) {
    const name = normalize(job.company);
    if (!name) continue;
    const words = name.split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
    const compactDomain = domain.replace(/ /g, '');
    let score = 0;
    if (haystack.includes(` ${name} `)) score = 3;
    else if (
      compactDomain &&
      (compactDomain.includes(name.replace(/ /g, '')) || words.some((w) => domain.split(' ').includes(w) || (w.length >= 5 && compactDomain.includes(w))))
    ) score = 2;
    else if (words.length && words.some((w) => w.length >= 5 && haystack.includes(` ${w} `))) score = 1;
    if (score && (!best || score > best.score)) best = { job, score };
  }
  return best?.job ?? null;
}

export interface JobEmailFinding {
  email_id: string;
  from: string;
  subject: string;
  date: string;
  kind: JobEmailKind;
  /** The tracked application it matches, if any. */
  application: { id: JobApplication['id']; company: string; role: string; status: JobStatus } | null;
  /** Status the tracker could move to (only when it is progress for a matched application). */
  suggested_status: JobStatus | null;
}

const QUERY = [
  '-category:promotions -category:social',
  '(subject:(application OR applying OR interview OR candidate OR candidacy OR position OR role OR offer OR assessment OR bewerbung OR sollicitatie OR lamaran)',
  'OR unfortunately OR interview OR "next steps" OR "coding challenge" OR leider OR helaas)',
].join(' ');

/** Recent job-related emails, classified and matched to tracked applications. Read-only: nothing is changed here. */
export async function scanJobEmails(mail: MailProvider, jobs: JobStore, days = 2, max = 15): Promise<JobEmailFinding[]> {
  const [found, tracked] = await Promise.all([mail.search(`newer_than:${days}d ${QUERY}`, max), jobs.listJobs({})]);
  const findings: JobEmailFinding[] = [];
  for (const e of found.messages) {
    const kind = classifyJobEmail(e);
    if (!kind) continue;
    const job = matchJob(e, tracked);
    const target = SUGGESTED[kind];
    const progress = job && target && OPEN_JOB_STATUSES.includes(job.status) && RANK[target] > RANK[job.status] ? target : null;
    findings.push({
      email_id: e.id,
      from: e.from,
      subject: e.subject,
      date: e.date,
      kind,
      application: job ? { id: job.id, company: job.company, role: job.role, status: job.status } : null,
      suggested_status: progress,
    });
  }
  return findings;
}
