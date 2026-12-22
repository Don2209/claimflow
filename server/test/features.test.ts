import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { SMTPServer } from 'smtp-server';
import { startFakeAi } from './fake-ai.ts';

/**
 * Deadlines and escalation, notifications, notes and tasks with mentions, decisions with approval limits, the manager
 * report, two-step sign-in and password resets, custom fields and branding, the API and webhooks, and bulk actions.
 */
const dataDir = mkdtempSync(join(tmpdir(), 'claimsflow-features-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'correct-horse-battery',
  ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4327',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '4328', SMTP_FROM: 'claims@insurer.example', ALLOW_PRIVATE_WEBHOOKS: '1',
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
smtp.listen(4328);
const fakeAi = startFakeAi(4327);
const hooks: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
const receiver = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => { hooks.push({ headers: req.headers, body }); res.end('ok'); });
}).listen(4329);

const { app } = await import('../app.ts');
const { ensureFirstManager } = await import('../auth.ts');
const { run, withOrg } = await import('../db.ts');
const { checkDeadlines, addHours } = await import('../sla.ts');
const { syncClaim } = await import('../lifecycle.ts');
const { codeAt } = await import('../totp.ts');

let boss = '';
async function call(method: string, path: string, body?: unknown, who = boss, headers: Record<string, string> = {}) {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { Cookie: who, Host: 'localhost', Origin: 'http://localhost', 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: any = await res.json().catch(() => ({}));
  return { status: res.status, data, cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], res };
}
const signIn = async (email: string, password: string) => (await call('POST', '/login', { email, password }, '')).cookie;
async function until<T>(check: () => Promise<T | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 150; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Never happened: ${what}`);
}
const roles = async () => (await call('GET', '/roles')).data as any[];
async function person(email: string, name: string, roleKey: string) {
  const role = (await roles()).find((r) => r.key === roleKey);
  const made = await call('POST', '/users', { email, name, roleId: role.id, password: `${roleKey}-long-password` });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  return { id: made.data.id as string, cookie: await signIn(email, `${roleKey}-long-password`) };
}

let officer: { id: string; cookie: string };
let other: { id: string; cookie: string };
let leader: { id: string; cookie: string };
let fileId = '';

before(async () => {
  await ensureFirstManager();
  boss = await signIn('boss@example.com', 'correct-horse-battery');
  officer = await person('officer@example.com', 'Olivia Officer', 'officer');
  other = await person('other@example.com', 'Oscar Other', 'officer');
  leader = await person('leader@example.com', 'Lerato Leader', 'team_leader');
  // The leader leads a team the officer is in, so the leader sees the officer's files.
  const team = (await call('POST', '/teams', { name: 'Motor', leadId: leader.id })).data;
  assert.equal((await call('PATCH', `/users/${officer.id}`, { teamId: team.id })).status, 200);
  fileId = (await call('POST', '/claims', { claimant_name: 'Test Person', policy_number: 'POL-1' })).data.id;
  assert.equal((await call('POST', `/claims/${fileId}/assign`, { userId: officer.id, override: true, reason: 'Test' })).status, 200);
});
after(() => {
  smtp.close();
  fakeAi.close();
  receiver.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('a decision within the limit stands; above it waits for someone else whose limit covers it', async () => {
  const small = await call('POST', `/claims/${fileId}/decisions`, { outcome: 'approve', amount: 5000, note: 'Clear cover' }, officer.cookie);
  assert.equal(small.status, 201);
  assert.equal(small.data.status, 'approved');

  const big = await call('POST', `/claims/${fileId}/decisions`, { outcome: 'approve', amount: 50000 }, officer.cookie);
  assert.equal(big.data.status, 'pending');
  assert.equal((await call('POST', `/claims/${fileId}/decisions`, { outcome: 'decline' }, officer.cookie)).status, 409, 'one waiting decision at a time');

  // The officer cannot approve; the leader (limit 100,000) is told and can.
  assert.equal((await call('POST', `/decisions/${big.data.id}/approve`, {}, officer.cookie)).status, 403);
  const bell = (await call('GET', '/notifications', undefined, leader.cookie)).data;
  assert.ok(bell.items.some((n: any) => n.kind === 'approval' && n.claimId === fileId));
  assert.equal((await call('GET', '/meta', undefined, leader.cookie)).data.counts.approvals, 1);
  assert.equal((await call('POST', `/decisions/${big.data.id}/reject`, {}, leader.cookie)).status, 400, 'a rejection needs a reason');
  const ok = await call('POST', `/decisions/${big.data.id}/approve`, { note: 'Agreed' }, leader.cookie);
  assert.equal(ok.data.status, 'approved');
  assert.ok((await call('GET', '/notifications', undefined, officer.cookie)).data.items.some((n: any) => n.kind === 'decided'));

  // Above the leader's own limit, the leader cannot approve either.
  const huge = await call('POST', `/claims/${fileId}/decisions`, { outcome: 'approve', amount: 500000 }, officer.cookie);
  assert.equal((await call('POST', `/decisions/${huge.data.id}/approve`, {}, leader.cookie)).status, 409);
  assert.equal((await call('POST', `/decisions/${huge.data.id}/approve`, {}, boss)).data.status, 'approved');
});

test('nobody can give an approval limit above their own', async () => {
  // Let the leader manage user types, then try to make one with a bigger limit than theirs.
  const tl = (await roles()).find((r) => r.key === 'team_leader');
  assert.equal((await call('PUT', `/roles/${tl.id}`, { ...tl, permissions: [...tl.permissions, 'roles.manage'] })).status, 200);
  const base = { name: 'Senior', description: '', permissions: ['files.view', 'decisions.make'], scope: 'own', classes: [], hidden: [] };
  assert.equal((await call('POST', '/roles', { ...base, limit: 200000 }, leader.cookie)).status, 403);
  assert.equal((await call('POST', '/roles', { ...base, limit: null }, leader.cookie)).status, 403, 'no limit is above every limit');
  const made = await call('POST', '/roles', { ...base, limit: 50000 }, leader.cookie);
  assert.equal(made.status, 201);
  assert.equal(made.data.limit, 50000);
});

test('notes tell the people mentioned who can see the file, and tasks reach their person', async () => {
  const note = await call('POST', `/claims/${fileId}/notes`, { body: 'Please check the quote @Olivia Officer and @Oscar Other' });
  assert.equal(note.status, 201);
  assert.ok(note.data.unseen, 'Oscar cannot see the file, so is not told');
  assert.ok((await call('GET', '/notifications', undefined, officer.cookie)).data.items.some((n: any) => n.kind === 'mention'));
  assert.ok(!(await call('GET', '/notifications', undefined, other.cookie)).data.items.some((n: any) => n.kind === 'mention'));

  assert.equal((await call('POST', `/claims/${fileId}/tasks`, { title: 'Call the assessor', assigneeId: other.id })).status, 400, 'cannot give a task on a file they cannot see');
  const task = await call('POST', `/claims/${fileId}/tasks`, { title: 'Call the assessor', assigneeId: officer.id, dueAt: '2020-01-01' });
  assert.equal(task.status, 201);
  const work = (await call('GET', '/my-work', undefined, officer.cookie)).data;
  assert.equal(work.tasks[0].title, 'Call the assessor');
  assert.equal((await call('PATCH', `/tasks/${task.data.id}`, { done: true }, officer.cookie)).status, 200);
  assert.equal((await call('GET', '/my-work', undefined, officer.cookie)).data.tasks.length, 0);
  const activity = (await call('GET', `/claims/${fileId}/activity`, undefined, officer.cookie)).data;
  assert.equal(activity.notes[0].mentions.length, 1);
  assert.ok(activity.tasks[0].doneAt);

  // The bell can be cleared.
  assert.equal((await call('POST', '/notifications/read', {}, officer.cookie)).data.unread, 0);
});

test('a file past its turnaround target is escalated once, to its person and their leader', async () => {
  assert.equal(addHours(new Date('2026-12-18T16:00:00Z'), 8, true).toISOString(), '2026-12-21T00:00:00.000Z', 'Friday 16:00 + 8 working hours skips the weekend');
  const rules = { enabled: true, defaultHours: 2, byClass: {}, workingDaysOnly: false, warnAt: 0.5 };
  assert.equal((await call('PUT', '/settings/deadlines', rules)).status, 200);
  let file = (await call('GET', `/claims/${fileId}`)).data;
  assert.ok(file.dueAt);
  assert.equal(file.deadline, 'soon', 'less than a day left');
  // Opened three hours ago: past due.
  await run('UPDATE claims SET created_at = ?, due_at = NULL WHERE id = ?', new Date(Date.now() - 3 * 3_600_000).toISOString(), fileId);
  await syncClaim(fileId);
  await withOrg('org_default', () => checkDeadlines());
  await withOrg('org_default', () => checkDeadlines());
  file = (await call('GET', `/claims/${fileId}`)).data;
  assert.equal(file.deadline, 'overdue');
  const overdue = (await call('GET', '/notifications', undefined, officer.cookie)).data.items.filter((n: any) => n.kind === 'overdue');
  assert.equal(overdue.length, 1, 'told once');
  assert.ok((await call('GET', '/notifications', undefined, leader.cookie)).data.items.some((n: any) => n.kind === 'escalated'));
  assert.ok((await call('GET', '/claims?due=overdue')).data.some((row: any) => row.id === fileId));
  // The overdue task from before is reminded too.
  assert.ok((await call('GET', '/notifications', undefined, officer.cookie)).data.items.some((n: any) => n.kind === 'task'));
});

test('the manager report counts what happened and exports to Excel', async () => {
  const report = (await call('GET', '/reports/overview?days=30')).data;
  assert.ok(report.opened >= 1);
  assert.ok(report.people.some((p: any) => p.name === 'Olivia Officer' && p.open === 1 && p.overdue === 1));
  assert.ok(report.decisions.some((d: any) => d.status === 'approved'));
  const xlsx = await call('GET', '/reports/overview.xlsx');
  assert.equal(xlsx.status, 200);
  assert.equal((await call('GET', '/reports/overview', undefined, officer.cookie)).status, 403);
});

test('two-step sign-in: a code after the password, recovery codes work once, and resets sign everyone out', async () => {
  const start = (await call('POST', '/me/two-step/start', {}, officer.cookie)).data;
  assert.match(start.url, /^otpauth:\/\/totp\//);
  assert.equal((await call('POST', '/me/two-step/confirm', { code: '000000' }, officer.cookie)).status, 400);
  const confirmed = await call('POST', '/me/two-step/confirm', { code: codeAt(start.secret, Math.floor(Date.now() / 30_000)) }, officer.cookie);
  assert.equal(confirmed.data.recoveryCodes.length, 10);

  const first = await call('POST', '/login', { email: 'officer@example.com', password: 'officer-long-password' }, '');
  assert.equal(first.data.needsCode, true);
  assert.ok(!first.cookie.startsWith('claimsflow_session='), 'no session from the password alone');
  assert.equal((await call('POST', '/login/code', { ticket: first.data.ticket, code: '123456' }, '')).status, 401);
  const second = await call('POST', '/login/code', { ticket: first.data.ticket, code: codeAt(start.secret, Math.floor(Date.now() / 30_000)) }, '');
  assert.equal(second.status, 200);
  officer.cookie = second.cookie;

  const recovery = confirmed.data.recoveryCodes[0];
  const again = await call('POST', '/login', { email: 'officer@example.com', password: 'officer-long-password' }, '');
  assert.equal((await call('POST', '/login/code', { ticket: again.data.ticket, code: recovery }, '')).status, 200);
  const third = await call('POST', '/login', { email: 'officer@example.com', password: 'officer-long-password' }, '');
  assert.equal((await call('POST', '/login/code', { ticket: third.data.ticket, code: recovery }, '')).status, 401, 'a recovery code works once');

  const security = (await call('GET', '/me/security', undefined, officer.cookie)).data;
  assert.equal(security.twoStep, true);
  assert.ok(security.sessions.length >= 2);
  assert.ok(security.sessions.some((s: any) => s.current));
  assert.ok((await call('POST', '/me/sessions/end-others', {}, officer.cookie)).data.ended >= 1);

  // A forgotten password: the same answer for anyone, a one-hour link by email, and every device signed out after.
  mail.length = 0;
  assert.equal((await call('POST', '/password/forgot', { email: 'nobody@example.com' }, '')).status, 200);
  assert.equal((await call('POST', '/password/forgot', { email: 'other@example.com' }, '')).status, 200);
  const message = await until(async () => mail.find((m) => /other@example\.com/.test(m) && /reset/.test(m)), 'the reset email');
  const token = /\/reset\/([A-Za-z0-9_-]{20,})/.exec(message.replace(/=\r\n/g, ''))?.[1];
  assert.ok(token);
  assert.equal((await call('GET', `/invite/${token}`, undefined, '')).data.kind, 'reset');
  const reset = await call('POST', `/invite/${token}`, { password: 'a-brand-new-password' }, '');
  assert.equal(reset.status, 200);
  assert.equal((await call('GET', '/me', undefined, other.cookie)).status, 401, 'the old session ended');
  other.cookie = reset.cookie;

  // An organisation can require it of everyone.
  assert.equal((await call('PUT', '/settings/security', { require2fa: true })).status, 200);
  assert.equal((await call('GET', '/me', undefined, other.cookie)).data.needsTwoStep, true);
  assert.equal((await call('POST', '/me/two-step/off', { password: 'officer-long-password' }, officer.cookie)).status, 409);
  await call('PUT', '/settings/security', { require2fa: false });
});

test('custom fields are checked, and sensitive ones are hidden from user types that hide that kind', async () => {
  const saved = await call('PUT', '/settings/fields', [
    { label: 'Broker code', type: 'text', onDesk: true },
    { label: 'Reserve', type: 'number', sensitive: 'money', onDesk: true },
    { label: 'Branch', type: 'select', options: ['Windhoek', 'Walvis Bay'] },
  ]);
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.map((f: any) => f.key), ['broker_code', 'reserve', 'branch']);
  assert.equal((await call('PATCH', `/claims/${fileId}`, { custom: { reserve: 'lots' } })).status, 400);
  assert.equal((await call('PATCH', `/claims/${fileId}`, { custom: { branch: 'Oshakati' } })).status, 400);
  assert.equal((await call('PATCH', `/claims/${fileId}`, { custom: { broker_code: 'BR-9', reserve: '12,500', branch: 'Windhoek' } })).status, 200);
  assert.equal((await call('GET', `/claims/${fileId}`)).data.custom.reserve, '12500');

  // Officers stop seeing amounts.
  const officerRole = (await roles()).find((r) => r.key === 'officer');
  assert.equal((await call('PUT', `/roles/${officerRole.id}`, { ...officerRole, hidden: ['money'] })).status, 200);
  const seen = (await call('GET', `/claims/${fileId}`, undefined, officer.cookie)).data;
  assert.equal(seen.custom.reserve, 'Hidden');
  assert.equal(seen.custom.broker_code, 'BR-9');
  const row = (await call('GET', '/claims', undefined, officer.cookie)).data.find((r: any) => r.id === fileId);
  assert.equal(row.custom.reserve, 'Hidden');
  assert.equal(row.customKinds, undefined);
  const csv = await app.request('/api/export/claims.csv', { headers: { Cookie: boss, Host: 'localhost' } });
  assert.match(await csv.text(), /Broker code.*Reserve/);

  // Branding shows on the public pages before sign-in.
  const logo = `data:image/png;base64,${Buffer.from('png').toString('base64')}`;
  assert.equal((await call('PUT', '/settings/branding', { name: 'Test Insurer', logo, color: '#1f4e79' })).status, 200);
  assert.equal((await call('PUT', '/settings/branding', { name: 'Test Insurer', logo: 'javascript:alert(1)', color: '' })).status, 400);
  const brand = (await call('GET', '/brand?org=CF', undefined, '')).data;
  assert.equal(brand.name, 'Test Insurer');
  assert.equal(brand.color, '#1f4e79');
});

test('API keys read and write files, and webhooks deliver signed events', async () => {
  const key = (await call('POST', '/integrations/keys', { name: 'ICE', scopes: ['read'] })).data.key as string;
  assert.match(key, /^cf_/);
  const bearer = { Authorization: `Bearer ${key}` };
  const list = await call('GET', '/v1/files', undefined, '', bearer);
  assert.equal(list.status, 200);
  assert.ok(list.data.data.some((f: any) => f.id === fileId));
  const ref = list.data.data.find((f: any) => f.id === fileId).ref;
  assert.equal((await call('GET', `/v1/files/${ref}`, undefined, '', bearer)).data.assignedTo.name, 'Olivia Officer');
  assert.equal((await call('POST', '/v1/files', { person: 'X' }, '', bearer)).status, 403, 'read-only key');
  assert.equal((await call('GET', '/v1/files', undefined, '', { Authorization: 'Bearer cf_wrong' })).status, 401);
  assert.equal((await call('GET', '/integrations/keys', undefined, officer.cookie)).status, 403);

  const hook = await call('POST', '/integrations/webhooks', { url: 'http://127.0.0.1:4329/hook', events: ['file.created', 'file.allocated'] });
  assert.equal(hook.status, 201);
  const secret = hook.data.secret as string;
  const writer = (await call('POST', '/integrations/keys', { name: 'Portal', scopes: ['read', 'write'] })).data.key;
  const made = await call('POST', '/v1/files', { person: 'From the API', reference: 'API-1' }, '', { Authorization: `Bearer ${writer}` });
  assert.equal(made.status, 201);
  const delivered = await until(async () => hooks.find((h) => h.headers['x-claimsflow-event'] === 'file.created' && h.body.includes('API-1')), 'the webhook');
  const [t, v1] = String(delivered.headers['x-claimsflow-signature']).split(',').map((part) => part.split('=')[1]);
  assert.equal(v1, createHmac('sha256', secret).update(`${t}.${delivered.body}`).digest('hex'));
  assert.equal(JSON.parse(delivered.body).data.ref, made.data.ref);
  await until(async () => (await call('GET', `/integrations/webhooks/${hook.data.id}/deliveries`)).data.some((d: any) => d.status === 'delivered') || undefined, 'the delivery to be marked delivered');

  // Revoked keys stop working.
  const keys = (await call('GET', '/integrations/keys')).data;
  await call('DELETE', `/integrations/keys/${keys.find((k: any) => k.name === 'ICE').id}`);
  assert.equal((await call('GET', '/v1/files', undefined, '', bearer)).status, 401);
});

test('bulk actions move several files at once, within what the person may do', async () => {
  const ids = [];
  for (let i = 0; i < 3; i += 1) ids.push((await call('POST', '/claims', { claimant_name: `Bulk ${i}` })).data.id);
  assert.equal((await call('POST', '/claims/bulk', { ids, action: 'assign', userId: other.id }, officer.cookie)).status, 403);
  const moved = await call('POST', '/claims/bulk', { ids, action: 'assign', userId: other.id, reason: 'Spreading the load' });
  assert.equal(moved.data.done, 3);
  assert.equal((await call('GET', '/claims?assigned=me', undefined, other.cookie)).data.length, 3);
  assert.equal((await call('POST', '/claims/bulk', { ids, action: 'handover' })).data.done, 3);
});
