import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { SMTPServer } from 'smtp-server';
import { startFakeAi } from './fake-ai.ts';

/**
 * The commercial desk: a law firm prices a matter from its rate card, a proposal below the margin floor needs a second
 * person, the client counters and accepts on their page without ever seeing cost or margin, bills give realisation and
 * volume tiers, walls hide a client's matters from everyone outside them, and conflict checks still find them.
 * Then the same desk for a lender and an insurer.
 */
const dataDir = mkdtempSync(join(tmpdir(), 'claimsflow-commercial-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'correct-horse-battery',
  ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4330',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '4331', SMTP_FROM: 'office@firm.example',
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
smtp.listen(4331);
const fakeAi = startFakeAi(4330);

const { app } = await import('../app.ts');
const { ensureFirstManager } = await import('../auth.ts');
const { get } = await import('../db.ts');

let boss = '';
async function call(method: string, path: string, body?: unknown, who = boss) {
  const res = await app.request(`/api${path}`, {
    method, headers: { Cookie: who, Host: 'localhost', Origin: 'http://localhost', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0] };
}
const signIn = async (email: string, password: string) => (await call('POST', '/login', { email, password }, '')).cookie;
async function until<T>(check: () => Promise<T | undefined | false> | T | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 150; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Never happened: ${what}`);
}
async function person(email: string, name: string, roleKey: string) {
  const role = ((await call('GET', '/roles')).data as any[]).find((r) => r.key === roleKey);
  const made = await call('POST', '/users', { email, name, roleId: role.id, password: `${roleKey}-long-password` });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  return { id: made.data.id as string, cookie: await signIn(email, `${roleKey}-long-password`) };
}

let lawyer: { id: string; cookie: string };
let outsider: { id: string; cookie: string };
let matter = '';
let token = '';
let template: any[] = [];

before(async () => {
  await ensureFirstManager();
  boss = await signIn('boss@example.com', 'correct-horse-battery');
  assert.equal((await call('PUT', '/settings/industry', { industry: 'legal' })).status, 200);
  lawyer = await person('lawyer@firm.example', 'Lindiwe Lawyer', 'officer');
  outsider = await person('outsider@firm.example', 'Otto Outsider', 'officer');
  const litigation = ((await call('GET', '/classes')).data as any[]).find((k) => k.name === 'Litigation');
  matter = (await call('POST', '/claims', { claimant_name: 'Acme Holdings', vehicle_reg: 'Beta Corp', class_id: litigation.id, contact_email: 'client@acme.example' })).data.id;
  assert.equal((await call('POST', `/claims/${matter}/assign`, { userId: lawyer.id, override: true, reason: 'Test' })).status, 200);
  token = (await get('SELECT portal_token FROM claims WHERE id = ?', matter))!.portal_token as string;
});
after(() => {
  smtp.close();
  fakeAi.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('a fee is priced from the rate card, and one below the margin floor needs someone else to approve it', async () => {
  const view = (await call('GET', `/claims/${matter}/commercial`, undefined, lawyer.cookie)).data;
  assert.equal(view.pack.offer, 'Fee proposal');
  assert.equal(view.template.length, 4, 'litigation starts with four phases');
  template = view.template;

  // Every default role earns about 60% margin, so the template is inside the 35% floor...
  const fair = (await call('POST', `/claims/${matter}/offers/preview`, { phases: template, terms: { feeType: 'fixed' } }, lawyer.cookie)).data;
  assert.ok(fair.margin > 59 && fair.margin < 62, String(fair.margin));
  assert.equal(fair.guard.ok, true);
  // ...and half off leaves 20%, below it.
  const cheap = { phases: template, terms: { feeType: 'fixed', discount: 50 }, included: ['Pleadings'], message: 'As discussed.' };
  const draft = await call('PUT', `/claims/${matter}/offers/draft`, cheap, lawyer.cookie);
  assert.equal(draft.data.round, 1);
  const submitted = await call('POST', `/claims/${matter}/offers/submit`, {}, lawyer.cookie);
  assert.equal(submitted.data.status, 'approval');
  assert.match(submitted.data.guardReason, /below the floor of 35%/);
  assert.equal((await call('POST', `/claims/${matter}/offers/send`, {}, lawyer.cookie)).status, 409, 'cannot send before approval');
  assert.equal((await call('POST', `/claims/${matter}/offers/${draft.data.id}/approve`, {}, lawyer.cookie)).status, 403);
  assert.equal((await call('POST', `/claims/${matter}/offers/${draft.data.id}/reject`, {})).status, 400, 'sending back needs a reason');
  const approved = await call('POST', `/claims/${matter}/offers/${draft.data.id}/approve`, { note: 'Strategic client' });
  assert.equal(approved.data.status, 'ready');
  assert.equal(approved.data.approvedBy, 'Manager');
});

test('the client sees the proposal without cost or margin, counters, and accepts the next round', async () => {
  const sent = await call('POST', `/claims/${matter}/offers/send`, {}, lawyer.cookie);
  assert.equal(sent.status, 200);
  assert.ok(sent.data.link.endsWith(token));
  await until(() => mail.find((m) => m.includes('client@acme.example') && m.includes('Fee proposal')), 'the proposal email');

  const portal = (await call('GET', `/portal/${token}`, undefined, '')).data;
  assert.equal(portal.offer.current.status, 'sent');
  assert.equal(portal.offer.current.message, 'As discussed.');
  const text = JSON.stringify(portal.offer);
  assert.ok(!/margin|"cost"|Margin/.test(text), 'nothing internal reaches the client');

  assert.equal((await call('POST', `/portal/${token}/offer`, { response: 'countered', name: 'Ann Acme' }, '')).status, 409, 'a counter needs an amount');
  const countered = await call('POST', `/portal/${token}/offer`, { response: 'countered', amount: 9000, note: 'We send you a lot of work', name: 'Ann Acme' }, '');
  assert.equal(countered.data.offer.current.status, 'countered');
  const bell = (await call('GET', '/notifications', undefined, lawyer.cookie)).data;
  assert.ok(bell.items.some((n: any) => n.kind === 'offer' && /countered round 1/.test(n.title)));

  // Round two, inside the floor, goes straight out.
  await call('PUT', `/claims/${matter}/offers/draft`, { phases: template, terms: { feeType: 'capped', discount: 10 } }, lawyer.cookie);
  assert.equal((await call('POST', `/claims/${matter}/offers/submit`, {}, lawyer.cookie)).data.status, 'ready');
  await call('POST', `/claims/${matter}/offers/send`, {}, lawyer.cookie);
  const accepted = await call('POST', `/portal/${token}/offer`, { response: 'accepted', name: 'Ann Acme' }, '');
  assert.equal(accepted.data.offer.current.status, 'accepted');
  assert.equal(accepted.data.offer.earlier[0].clientAmount, 9000);
  assert.equal((await call('POST', `/portal/${token}/offer`, { response: 'declined', name: 'Ann Acme' }, '')).status, 409, 'answered once');

  const offers = (await call('GET', `/claims/${matter}/commercial`, undefined, lawyer.cookie)).data.offers;
  assert.deepEqual(offers.map((o: any) => o.status), ['accepted', 'superseded']);
  assert.equal(offers[0].clientName, 'Ann Acme');
});

test('bills give realisation, and billed spend moves a client up their volume tiers', async () => {
  const offers = (await call('GET', `/claims/${matter}/commercial`, undefined, lawyer.cookie)).data.offers;
  const agreed = offers[0].total as number;
  assert.equal((await call('POST', `/claims/${matter}/bills`, { amount: agreed, writtenOff: agreed / 10 }, lawyer.cookie)).status, 201);
  const insight = (await call('GET', '/commercial/insights?days=30')).data;
  assert.equal(insight.overall.won, 1);
  assert.equal(Math.round(insight.overall.realisation), 90);
  assert.ok(insight.overall.concession < 0, 'the agreed round (10% off) was above the first one (50% off)');

  assert.equal((await call('PUT', '/commercial/clients', { name: 'Acme Holdings', tiers: [{ from: 0, pct: 0 }, { from: 1000, pct: 10 }] }, lawyer.cookie)).status, 403);
  const terms = await call('PUT', '/commercial/clients', { name: 'Acme Holdings', tiers: [{ from: 1000, pct: 10 }, { from: 0, pct: 0 }, { from: 1e9, pct: 20 }] });
  assert.equal(terms.data.discount, 10);
  assert.equal(terms.data.next.pct, 20);
  const preview = (await call('POST', `/claims/${matter}/offers/preview`, { phases: template }, lawyer.cookie)).data;
  assert.ok(preview.lines.some((line: any) => line.label === 'Volume discount 10%'));
});

test('a wall hides a client from everyone outside it, Owners included, but conflict checks still find it', async () => {
  assert.equal((await call('POST', '/walls', { clientName: 'Acme Holdings', members: [lawyer.id] }, lawyer.cookie)).status, 403);
  assert.equal((await call('POST', '/walls', { clientName: 'acme holdings ', members: [] })).status, 400, 'someone must be inside');
  const wall = await call('POST', '/walls', { clientName: 'Acme Holdings', members: [lawyer.id], reason: 'Former client of a partner' });
  assert.equal(wall.status, 201);
  assert.equal(wall.data.files, 1);

  assert.equal((await call('GET', `/claims/${matter}`)).status, 404, 'the Owner is outside the wall');
  assert.ok(!(await call('GET', '/claims')).data.items?.some?.((row: any) => row.id === matter));
  assert.equal((await call('GET', `/claims/${matter}`, undefined, lawyer.cookie)).status, 200);

  const found = (await call('POST', '/conflicts/search', { names: ['beta corp', 'Nobody Known'] }, outsider.cookie)).data;
  assert.equal(found[0].hits.length, 1);
  assert.equal(found[0].hits[0].role, 'other');
  assert.equal(found[0].hits[0].walled, true);
  assert.equal(found[1].hits.length, 0);

  assert.equal((await call('POST', `/claims/${matter}/conflicts`, { names: ['Beta Corp'], outcome: 'conflict' }, lawyer.cookie)).status, 400, 'a conflict needs a note');
  const cleared = await call('POST', `/claims/${matter}/conflicts`, { names: ['Beta Corp'], outcome: 'clear' }, lawyer.cookie);
  assert.equal(cleared.status, 201);

  await call('DELETE', `/walls/${wall.data.id}`);
  assert.equal((await call('GET', `/claims/${matter}`)).status, 200, 'visible again once the wall comes down');
});

test('a lender offers a loan above its minimum rate, and an insurer settles within the maker\'s limit', async () => {
  assert.equal((await call('PUT', '/settings/industry', { industry: 'lending' })).status, 200);
  const loan = (await call('POST', '/claims', { claimant_name: 'Borrower' })).data.id;
  const fair = (await call('POST', `/claims/${loan}/offers/preview`, { terms: { principal: 100000, rate: 12, months: 12, income: 30000 } })).data;
  assert.equal(fair.figures.find((f: any) => f.label === 'Monthly instalment').value, '8,884.88');
  assert.equal(fair.guard.ok, true);
  const low = (await call('POST', `/claims/${loan}/offers/preview`, { terms: { principal: 100000, rate: 5, months: 12, income: 20000 } })).data;
  assert.equal(low.guard.ok, false);
  assert.match(low.guard.reason, /below the minimum of 12%.*of income/);

  assert.equal((await call('PUT', '/settings/industry', { industry: 'insurance' })).status, 200);
  const claim = (await call('POST', '/claims', { claimant_name: 'Driver' })).data.id;
  await call('POST', `/claims/${claim}/assign`, { userId: lawyer.id, override: true, reason: 'Test' });
  const lines = [{ label: 'Assessed loss', amount: 25000, kind: 'charge' }, { label: 'Less excess', amount: 2500, kind: 'deduction' }];
  const worked = (await call('POST', `/claims/${claim}/offers/preview`, { lines }, lawyer.cookie)).data;
  assert.equal(worked.total, 22500);
  assert.equal(worked.guard.ok, false, 'above the officer limit of 10,000');
  assert.equal((await call('POST', `/claims/${claim}/offers/preview`, { lines }, boss)).data.guard.ok, true, 'the Owner has no limit');
});
