import { fromApi, JobHuntStore, toApi } from '../src/jobs/jobhunt.store';

const API_APP = {
  id: '6f1c2a4e-1111-4222-8333-944455556666', company: 'Nordwave', role: 'Backend Developer', status: 'interview', location: 'Amsterdam',
  country: 'Netherlands', url: null, appliedAt: '2026-12-01', followUpAt: '2026-12-20', nextAction: 'Prepare system design', notes: null,
  updatedAt: '2026-12-16T10:00:00.000Z',
};

function fakeApi() {
  const calls: Array<{ method: string; url: string; body?: any; auth?: string }> = [];
  let logins = 0;
  let expireNext = false;
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const auth = (init.headers as Record<string, string>).authorization;
    calls.push({ method: init.method ?? 'GET', url, body, auth });
    if (url.endsWith('/auth/login')) {
      logins++;
      return body.password === 'right' ? new Response(JSON.stringify({ accessToken: `T${logins}` }), { status: 200 }) : new Response(JSON.stringify({ message: 'Invalid email or password' }), { status: 401 });
    }
    if (expireNext) { expireNext = false; return new Response('{}', { status: 401 }); }
    if (url.includes('/applications/missing')) return new Response(JSON.stringify({ message: 'Validation failed (uuid is expected)' }), { status: 400 });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.includes('/applications?')) return new Response(JSON.stringify([API_APP, { ...API_APP, id: 'x2', company: 'Later', followUpAt: '2027-01-30' }]), { status: 200 });
    return new Response(JSON.stringify({ ...API_APP, ...body }), { status: 200 });
  });
  return { calls, fetchImpl, expire: () => { expireNext = true; }, logins: () => logins };
}

describe('Job Hunt API store', () => {
  it('maps fields and statuses both ways', () => {
    expect(fromApi(API_APP)).toMatchObject({ id: API_APP.id, status: 'interviewing', location: 'Amsterdam, Netherlands', appliedOn: '2026-12-01', nextActionOn: '2026-12-20', nextAction: 'Prepare system design' });
    expect(toApi({ status: 'interviewing', nextActionOn: '2026-12-21', notes: undefined })).toEqual({ status: 'interview', followUpAt: '2026-12-21' });
  });

  it('logs in once, sends the token and re-logs in when it expires', async () => {
    const api = fakeApi();
    const store = new JobHuntStore({ baseUrl: 'http://jobhunt/api/', email: 'me@x.com', password: 'right', fetchImpl: api.fetchImpl as any });
    await store.getJob(API_APP.id);
    await store.getJob(API_APP.id);
    expect(api.logins()).toBe(1);
    expect(api.calls[1]).toMatchObject({ url: `http://jobhunt/api/applications/${API_APP.id}`, auth: 'Bearer T1' });
    api.expire();
    expect(await store.getJob(API_APP.id)).not.toBeNull();
    expect(api.logins()).toBe(2);
  });

  it('filters open jobs and follow-ups through the API', async () => {
    const api = fakeApi();
    const store = new JobHuntStore({ baseUrl: 'http://jobhunt/api', email: 'me@x.com', password: 'right', fetchImpl: api.fetchImpl as any });
    const due = await store.listJobs({ followUpBy: '2026-12-31' });
    const listCall = api.calls.find((c) => c.url.includes('/applications?'))!;
    expect(listCall.url).toContain('status=wishlist%2Capplied%2Cscreening%2Cinterview%2Coffer');
    expect(listCall.url).toContain('sort=followUp');
    expect(due.map((j) => j.company)).toEqual(['Nordwave']);
  });

  it('returns null / false for unknown ids and surfaces login errors', async () => {
    const api = fakeApi();
    const store = new JobHuntStore({ baseUrl: 'http://jobhunt/api', email: 'me@x.com', password: 'right', fetchImpl: api.fetchImpl as any });
    expect(await store.getJob('missing')).toBeNull();
    expect(await store.deleteJob(API_APP.id)).toBe(true);
    const bad = new JobHuntStore({ baseUrl: 'http://jobhunt/api', email: 'me@x.com', password: 'wrong', fetchImpl: fakeApi().fetchImpl as any });
    await expect(bad.listJobs({})).rejects.toThrow('Invalid email or password');
  });
});
