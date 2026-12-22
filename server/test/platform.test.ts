import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { SMTPServer } from 'smtp-server';
import { startFakeAi } from './fake-ai.ts';

/**
 * The platform: plans with limits, metered usage, invoices with overage, health, support access only with the client's
 * permission, and outside vendors who see only the work sent to them.
 */
const dataDir = mkdtempSync(join(tmpdir(), 'claimsflow-platform-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'correct-horse-battery',
  ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4332',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '4333', SMTP_FROM: 'office@platform.example',
});
const mail: string[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ['STARTTLS'],
  onData(stream, _session, done) {
    let raw = '';
    stream.on('data', (chunk) => (raw += chunk));
    stream.on('end', () => (mail.push(raw), done()));
  },
});
smtp.listen(4333);
const fakeAi = startFakeAi(4332);

const { app } = await import('../app.ts');
const { ensureFirstManager } = await import('../auth.ts');
const { get, all } = await import('../db.ts');
const { meter, month } = await import('../platform.ts');

const PDF = (text: string) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);
let boss = '';
async function call(method: string, path: string, body?: unknown, who = boss) {
  const form = body instanceof FormData;
  const res = await app.request(`/api${path}`, {
    method,
    headers: { Cookie: who, Host: 'localhost', Origin: 'http://localhost', ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
}
const upload = (...files: [string, Buffer][]) => {
  const form = new FormData();
  for (const [name, data] of files) form.append('files', new File([new Uint8Array(data)], name));
  return form;
};
const signIn = async (email: string, password: string) => (await call('POST', '/login', { email, password }, '')).cookie;
async function until<T>(check: () => Promise<T | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 150; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Never happened: ${what}`);
}

let client = '';
let lena = '';
let tinyPlan = '';

before(async () => {
  await ensureFirstManager();
  boss = await signIn('boss@example.com', 'correct-horse-battery');
  const plan = await call('POST', '/platform/plans', { name: 'Tiny', price: 100, trialDays: 0, limits: { users: 3, files: 2 }, overage: { file: 5 } });
  assert.equal(plan.status, 201, JSON.stringify(plan.data));
  tinyPlan = plan.data.id;
  const made = await call('POST', '/platform/organisations', { name: 'Lend Well', code: 'LW', industry: 'lending', ownerName: 'Lena', ownerEmail: 'lena@lendwell.example', planId: tinyPlan });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  client = made.data.id;
  lena = (await call('POST', `/invite/${made.data.inviteLink.split('/').pop()}`, { password: 'lena-long-password' }, '')).cookie;
  assert.ok(lena);
});
after(() => {
  smtp.close();
  fakeAi.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('only the platform admin sees the platform', async () => {
  assert.equal((await call('GET', '/platform/overview', undefined, lena)).status, 403);
  assert.equal((await call('GET', '/platform/clients', undefined, lena)).status, 403);
  assert.equal((await call('POST', `/platform/clients/${client}/invoices`, { period: month() }, lena)).status, 403);
  const overview = await call('GET', '/platform/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.data.days.length, 30);
  assert.ok(overview.data.totals.clients >= 2);
});

test('the people limit holds, and usage is metered per client', async () => {
  const roles = (await call('GET', '/roles', undefined, lena)).data as any[];
  const officer = roles.find((r) => r.key === 'officer');
  for (const n of [1, 2]) {
    const made = await call('POST', '/users', { email: `p${n}@lendwell.example`, name: `Person ${n}`, roleId: officer.id, password: 'person-long-password' }, lena);
    assert.equal(made.status, 201, JSON.stringify(made.data));
  }
  const refused = await call('POST', '/users', { email: 'p3@lendwell.example', name: 'Person 3', roleId: officer.id, password: 'person-long-password' }, lena);
  assert.equal(refused.status, 402);
  assert.match(refused.data.error, /Tiny plan allows 3 people/);

  await meter('ai_calls', 4, client);
  await meter('ai_input_tokens', 2_000_000, client);
  const detail = await call('GET', `/platform/clients/${client}`);
  assert.equal(detail.data.usage.aiCalls, 4);
  assert.equal(detail.data.usage.aiCost, 6, '2 million input tokens at 3 a million');
  assert.equal(detail.data.history.length, 6);
  assert.ok(detail.data.limits.find((l: any) => l.key === 'users' && l.share === 1));
  assert.ok(detail.data.health.reasons.some((r: any) => /People: 3 of 3/.test(r.text)));

  const billing = await call('GET', '/billing', undefined, lena);
  assert.equal(billing.status, 200);
  assert.equal(billing.data.plan.name, 'Tiny');
  assert.equal(billing.data.usage.aiCalls, 4);
});

test('invoices add overage, are made once, and are paid or voided once', async () => {
  for (const name of ['Ann', 'Ben', 'Cy']) assert.equal((await call('POST', '/claims', { claimant_name: name }, lena)).status, 201);
  // In the trial the month is free.
  await call('PATCH', `/platform/clients/${client}`, { trialEndsAt: '2099-01-01' });
  assert.equal((await call('POST', `/platform/clients/${client}/invoices`, { period: month() })).status, 409);
  assert.equal((await call('PATCH', `/platform/clients/${client}`, { trialEndsAt: null })).status, 200);

  const made = await call('POST', `/platform/clients/${client}/invoices`, { period: month() });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.equal(made.data.total, 105, 'the plan plus one file beyond the limit of 2');
  assert.equal(made.data.lines[1].quantity, 1);
  const again = await call('POST', `/platform/clients/${client}/invoices`, { period: month() });
  assert.equal(again.status, 200);
  assert.equal(again.data.id, made.data.id);
  await until(async () => mail.some((m) => m.includes(made.data.number)), 'the invoice email');

  const ownSide = await call('GET', '/billing', undefined, lena);
  assert.equal(ownSide.data.invoices.length, 1);
  assert.equal((await call('POST', `/platform/invoices/${made.data.id}/paid`)).data.status, 'paid');
  assert.equal((await call('POST', `/platform/invoices/${made.data.id}/void`)).status, 409);
  const revenue = (await call('GET', '/platform/overview')).data.revenue;
  assert.ok(revenue.mrr >= 100);
  assert.equal(revenue.months.at(-1).paid >= 105, true);
});

test('support enters only with permission, looks only when told to, and leaves a trail', async () => {
  assert.equal((await call('POST', `/platform/clients/${client}/support/enter`)).status, 403, 'no grant yet');
  const people = await call('GET', '/users', undefined, lena);
  const officerCookie = await signIn('p1@lendwell.example', 'person-long-password');
  assert.equal((await call('POST', '/support/grant', { level: 'view', hours: 1 }, officerCookie)).status, 403, 'only an Owner lets support in');
  assert.ok(people.status === 200);
  assert.equal((await call('POST', '/support/grant', { level: 'view', hours: 2 }, lena)).status, 400, 'hours from the list only');
  assert.equal((await call('POST', '/support/grant', { level: 'view', hours: 1, reason: 'Help with a report' }, lena)).status, 201);

  const entered = await call('POST', `/platform/clients/${client}/support/enter`);
  assert.equal(entered.status, 200, JSON.stringify(entered.data));
  const me = await call('GET', '/me');
  assert.equal(me.data.support?.level, 'view');
  const files = await call('GET', '/claims');
  assert.equal(files.status, 200);
  assert.ok(files.data.rows?.some?.((r: any) => r.claimant_name === 'Ann') ?? JSON.stringify(files.data).includes('Ann'), 'sees the client files');
  assert.equal((await call('POST', '/claims', { claimant_name: 'Sneaky' })).status, 403, 'looking only');
  assert.equal((await call('POST', '/support/leave')).status, 200);
  assert.equal((await call('GET', '/me')).data.support, null);

  // Full access, then the Owner ends it and support is out at once.
  await call('POST', '/support/grant', { level: 'full', hours: 4 }, lena);
  await call('POST', `/platform/clients/${client}/support/enter`);
  const fixed = await call('POST', '/claims', { claimant_name: 'Fixed by support' });
  assert.equal(fixed.status, 201);
  assert.equal((await call('POST', '/users', { email: 'x@y.example', name: 'X', roleId: 'r', password: 'xxxxxxxxxxxx' })).status, 403, 'support never manages people');
  assert.equal((await call('DELETE', '/support/grant', undefined, lena)).status, 200);
  assert.equal((await call('GET', '/me')).data.support, null);

  const trail = (await all("SELECT actor, action FROM audit WHERE org_id = ? AND entity = 'support' ORDER BY at", client)).map((r) => r.action);
  assert.ok(trail.includes('Let ClaimsFlow support in'));
  assert.ok(trail.includes('Support entered the account'));
  assert.ok(trail.includes('Support left the account'));
  assert.ok(trail.includes('Ended ClaimsFlow support access'));
  const created = await get("SELECT actor FROM audit WHERE org_id = ? AND claim_ref IS NOT NULL AND actor LIKE '%support%' LIMIT 1", client);
  assert.ok(created, 'the change made by support is in the client trail under support');
});

test('a vendor joins, sees only their job and its shared documents, reports into the file and invoices', async () => {
  const pack = (await call('GET', '/vendors/pack', undefined, lena)).data;
  assert.equal(pack.word, 'service provider');
  const added = await call('POST', '/vendors', { name: 'Valuers Ltd', contact: 'Vic', email: 'vic@valuers.example', services: ['Property valuation'] }, lena);
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.match(added.data.inviteLink, /\/vendor\/join\//);
  const token = added.data.inviteLink.split('/').pop();
  assert.equal((await call('GET', `/vendor/join/${token}`, undefined, '')).data.email, 'vic@valuers.example');
  const vic = (await call('POST', `/vendor/join/${token}`, { password: 'vic-long-password' }, '')).cookie;
  assert.match(vic, /claimsflow_vendor=/);
  assert.equal((await call('POST', `/vendor/join/${token}`, { password: 'again-long-password' }, '')).status, 404, 'the link works once');
  assert.equal((await call('POST', '/vendor/login', { email: 'vic@valuers.example', password: 'wrong-password' }, '')).status, 401);
  assert.equal((await call('GET', '/vendor/jobs', undefined, '')).status, 401);
  assert.equal((await call('GET', '/claims', undefined, vic)).status, 401, 'a vendor is not staff');

  const file = (await call('POST', '/claims', { claimant_name: 'Dora Debtor', vehicle_reg: 'Erf 12' }, lena)).data.id;
  await call('POST', `/claims/${file}/documents`, upload(['deed.pdf', PDF('deed')], ['payslip.pdf', PDF('payslip')]), lena);
  const docs = await all('SELECT id, filename FROM documents WHERE claim_id = ?', file);
  const deed = docs.find((d) => d.filename === 'deed.pdf')!.id as string;
  const payslip = docs.find((d) => d.filename === 'payslip.pdf')!.id as string;

  const sent = await call('POST', `/claims/${file}/jobs`, { vendorId: added.data.id, service: 'Property valuation', instructions: 'Value the house.', dueAt: '2099-01-10', sharedDocs: [deed] }, lena);
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  const jobId = sent.data.id;

  const jobs = (await call('GET', '/vendor/jobs', undefined, vic)).data;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].client, 'Lend Well');
  const job = (await call('GET', `/vendor/jobs/${jobId}`, undefined, vic)).data;
  assert.deepEqual(job.documents.map((d: any) => d.filename), ['deed.pdf']);
  assert.equal(job.file.person.value, 'Dora Debtor');
  assert.equal(JSON.stringify(job).includes('payslip'), false, 'nothing unshared is listed');
  const getDoc = (id: string) => app.request(`/api/vendor/jobs/${jobId}/documents/${id}`, { headers: { Cookie: vic, Host: 'localhost' } });
  assert.equal((await getDoc(deed)).status, 200);
  assert.equal((await getDoc(payslip)).status, 404, 'an unshared document cannot be fetched');

  assert.equal((await call('POST', `/vendor/jobs/${jobId}/reports`, upload(['early.pdf', PDF('early')]), vic)).status, 409, 'accept first');
  assert.equal((await call('POST', `/vendor/jobs/${jobId}/accept`, { amount: 900, note: 'Friday' }, vic)).status, 200);
  const report = await call('POST', `/vendor/jobs/${jobId}/reports`, upload(['valuation.pdf', PDF('valuation report')]), vic);
  assert.deepEqual(report.data.added, ['valuation.pdf']);
  const landed = await get("SELECT job_id, origin FROM documents WHERE claim_id = ? AND filename = 'valuation.pdf'", file);
  assert.equal(landed?.job_id, jobId);
  assert.equal((await call('POST', `/vendor/jobs/${jobId}/submit`, {}, vic)).status, 200);
  assert.equal((await call('POST', `/vendor/jobs/${jobId}/invoice`, {}, vic)).status, 400, 'an amount is needed');
  assert.equal((await call('POST', `/vendor/jobs/${jobId}/invoice`, { amount: 950, note: 'Includes travel' }, vic)).status, 200);

  const staffSide = (await call('GET', `/claims/${file}/jobs`, undefined, lena)).data;
  assert.equal(staffSide.jobs[0].reports[0].filename, 'valuation.pdf');
  assert.equal((await call('POST', `/jobs/${jobId}/paid`, {}, lena)).status, 409, 'approve before paying');
  assert.equal((await call('POST', `/jobs/${jobId}/reject-invoice`, {}, lena)).status, 400, 'say why');
  assert.equal((await call('POST', `/jobs/${jobId}/approve-invoice`, {}, lena)).status, 200);
  assert.equal((await call('POST', `/jobs/${jobId}/paid`, {}, lena)).status, 200);
  assert.equal((await call('POST', `/jobs/${jobId}/complete`, {}, lena)).status, 400, 'a rating is needed');
  const done = await call('POST', `/jobs/${jobId}/complete`, { rating: 5, note: 'Quick and clear' }, lena);
  assert.equal(done.data.status, 'completed');

  // Another organisation's staff and jobs stay out of reach.
  assert.equal((await call('GET', `/claims/${file}/jobs`)).status, 404, 'the platform admin is in another organisation');
  assert.equal((await call('POST', `/jobs/${jobId}/cancel`)).status, 404);
  assert.equal((await call('GET', '/vendor/jobs/not-a-job', undefined, vic)).status, 404);

  const directory = (await call('GET', '/vendors', undefined, lena)).data;
  assert.equal(directory[0].joined, true);
  assert.equal(directory[0].stats.rating, 5);
  const platformVendors = (await call('GET', '/platform/vendors')).data;
  assert.equal(platformVendors.find((v: any) => v.email === 'vic@valuers.example')?.jobs, 1);
});
