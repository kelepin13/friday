import { classifyJobEmail, matchJob, scanJobEmails } from '../src/jobs/job-emails';
import { localJobStore } from '../src/jobs/job-store';
import { EmailSummary, MailProvider } from '../src/integrations/google/gmail';
import { InMemoryStore } from '../src/memory/in-memory.store';
import { JobFields } from '../src/memory/memory.store';

const job = (over: Partial<JobFields>): JobFields => ({
  company: 'Acme', role: 'Engineer', status: 'applied', location: null, url: null, appliedOn: null, nextAction: null, nextActionOn: null, notes: null, ...over,
});
const email = (over: Partial<EmailSummary>): EmailSummary => ({ id: 'm1', from: 'Recruiting <jobs@acme.com>', subject: '', date: '2026-12-16T08:00:00Z', snippet: '', unread: true, ...over });

class FakeMail implements MailProvider {
  queries: string[] = [];
  constructor(private readonly messages: EmailSummary[]) {}
  async isReady() { return true; }
  async search(query: string) { this.queries.push(query); return { messages: this.messages, estimatedTotal: this.messages.length }; }
  async read(): Promise<never> { throw new Error('not used'); }
}

describe('job email classification', () => {
  it.each([
    ['Your application at Nordwave', 'Unfortunately we have decided to move forward with other candidates.', 'rejection'],
    ['Absage: Ihre Bewerbung', 'leider müssen wir Ihnen mitteilen…', 'rejection'],
    ['Re: Interview', 'Could you share your availability for a first interview next week?', 'interview'],
    ['Next steps', 'Please complete the HackerRank coding challenge within 5 days', 'assessment'],
    ['Offer letter', 'We are pleased to offer you the position', 'offer'],
    ['Thank you for applying', 'We have received your application and will review it', 'received'],
    ['Weekly newsletter', 'Top 10 tips for productivity', null],
  ])('%s → %s', (subject, snippet, kind) => {
    expect(classifyJobEmail({ subject, snippet })).toBe(kind);
  });

  it('a rejection that mentions an interview is still a rejection', () => {
    expect(classifyJobEmail({ subject: 'Your interview with us', snippet: 'Unfortunately we will not be moving forward.' })).toBe('rejection');
  });
});

describe('matching emails to applications', () => {
  const jobs = [
    { ...job({ company: 'Nordwave B.V.' }), id: 1, updatedAt: new Date() },
    { ...job({ company: 'Vistula Soft' }), id: 2, updatedAt: new Date() },
  ];
  it('matches by company name, sender domain or a distinctive word', () => {
    expect(matchJob(email({ from: 'Talent <talent@greenhouse.io>', subject: 'Your application to Nordwave B.V.' }), jobs)?.id).toBe(1);
    expect(matchJob(email({ from: 'HR <hr@vistula.pl>', subject: 'Update' }), jobs)?.id).toBe(2);
    expect(matchJob(email({ from: 'x@y.com', snippet: 'thanks for your interest in Vistula' }), jobs)?.id).toBe(2);
    expect(matchJob(email({ from: 'x@y.com', subject: 'Your application to Booking.com' }), jobs)).toBeNull();
  });
});

describe('scanJobEmails', () => {
  it('suggests only forward moves for open applications and keeps unmatched findings', async () => {
    const store = new InMemoryStore();
    await store.addJob(job({ company: 'Nordwave', status: 'applied' }));
    await store.addJob(job({ company: 'Lisbon Labs', status: 'interviewing' }));
    await store.addJob(job({ company: 'Porto Cloud', status: 'rejected' }));
    const mail = new FakeMail([
      email({ id: 'a', from: 'jobs@nordwave.com', subject: 'Your application', snippet: 'Unfortunately we went with other candidates' }),
      email({ id: 'b', from: 'hr@lisbonlabs.pt', subject: 'Thank you for applying', snippet: 'We have received your application' }),
      email({ id: 'c', from: 'hr@portocloud.pt', subject: 'Interview', snippet: 'Can we schedule a call?' }),
      email({ id: 'd', from: 'talent@newco.io', subject: 'Interview invitation', snippet: 'Your availability next week?' }),
      email({ id: 'e', from: 'news@medium.com', subject: 'Daily digest', snippet: 'Stories for you' }),
    ]);
    const found = await scanJobEmails(mail, localJobStore(store), 2);
    expect(mail.queries[0]).toContain('newer_than:2d');
    expect(found.map((f) => [f.email_id, f.kind, f.application?.company ?? null, f.suggested_status])).toEqual([
      ['a', 'rejection', 'Nordwave', 'rejected'],
      ['b', 'received', 'Lisbon Labs', null], // never moves an interview back
      ['c', 'interview', 'Porto Cloud', null], // closed application: no suggestion
      ['d', 'interview', null, null],
    ]);
  });
});
