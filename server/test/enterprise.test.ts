import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { SMTPServer } from 'smtp-server';
import { startFakeAi } from './fake-ai.ts';

/**
 * Organisations, user types, the manager hierarchy, and the intake work Old Mutual asked for: sorting new files from
 * correspondence, holding files until complete, requesting what is missing, and allocating by load.
 */
const dataDir = mkdtempSync(join(tmpdir(), 'claimsflow-enterprise-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'correct-horse-battery',
  ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4325',
  SMTP_HOST: '127.0.0.1', SMTP_PORT: '4326', SMTP_FROM: 'claims@insurer.example',
});

const mail: string[] = [];
const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ['STARTTLS'],
  onData(stream, _session, done) {
    let raw = '';
    stream.on('data', (chunk) => (raw += chunk));
    stream.on('end', () => (mail.push(raw), done()));
  },
});
smtp.listen(4326);
const fakeAi = startFakeAi(4325);

const { app } = await import('../app.ts');
const { ensureFirstManager } = await import('../auth.ts');
const { ingestEmail } = await import('../email.ts');
const { withOrg } = await import('../db.ts');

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
const signIn = async (email: string, password: string) => (await call('POST', '/login', { email, password }, '')).cookie;
const upload = (...files: [string, Buffer][]) => {
  const form = new FormData();
  for (const [name, data] of files) form.append('files', new File([new Uint8Array(data)], name));
  return form;
};
async function until<T>(check: () => Promise<T | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 150; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`Never happened: ${what}`);
}
const email = (id: string, subject: string, from = 'desk@broker.example', body = 'Documents attached.', extra: string[] = [], attach = true) => Buffer.from([
  `From: Broker <${from}>`, 'To: claims@insurer.example', `Subject: ${subject}`, `Message-ID: <${id}@x>`, ...extra, 'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="B"', '', '--B', 'Content-Type: text/plain', '', body,
  ...(attach ? ['--B', 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename="form.pdf"', 'Content-Transfer-Encoding: base64', '', PDF(id).toString('base64')] : []),
  '--B--', ''].join('\r\n'));

before(async () => {
  await ensureFirstManager();
  boss = await signIn('boss@example.com', 'correct-horse-battery');
  assert.ok(boss);
});
after(() => {
  smtp.close();
  fakeAi.close();
  rmSync(dataDir, { recursive: true, force: true });
});

test('organisations are walled off from one another', async () => {
  const made = await call('POST', '/platform/organisations', { name: 'Lend Well', code: 'LW', industry: 'lending', ownerName: 'Lena', ownerEmail: 'lena@lendwell.example' });
  assert.equal(made.status, 201);
  const token = made.data.inviteLink.split('/').pop();
  const accepted = await call('POST', `/invite/${token}`, { password: 'lena-long-password' }, '');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.organisation.code, 'LW');
  const lena = accepted.cookie;
  assert.equal((await call('POST', `/invite/${token}`, { password: 'another-password' }, '')).status, 404, 'an invitation works once');

  const theirs = (await call('POST', '/claims', {}, lena)).data;
  const ours = (await call('POST', '/claims', {})).data;
  assert.match(theirs.ref, /^LW-/);
  assert.match(ours.ref, /^CF-/);
  assert.equal((await call('GET', '/meta', undefined, lena)).data.industry.id, 'lending');

  // Neither side can see, open, change or count the other's files, people or audit trail.
  assert.ok(!(await call('GET', '/claims')).data.some((row: any) => row.id === theirs.id));
  assert.equal((await call('GET', `/claims/${theirs.id}`)).status, 404);
  assert.equal((await call('PATCH', `/claims/${ours.id}`, { notes: 'x' }, lena)).status, 404);
  assert.ok(!(await call('GET', '/users', undefined, lena)).data.some((user: any) => user.email === 'boss@example.com'));
  assert.ok(!(await call('GET', '/audit', undefined, lena)).data.some((row: any) => row.claim_ref === ours.ref));
  assert.ok(!(await call('GET', '/audit')).data.some((row: any) => row.claim_ref === theirs.ref));
  assert.equal((await call('GET', `/claims?q=${theirs.ref}`)).data.length, 0);
  assert.equal((await call('GET', '/platform/organisations', undefined, lena)).status, 403, 'only the platform admin sees organisations');

  // A suspended organisation cannot sign in.
  await call('PATCH', `/platform/organisations/${made.data.id}`, { status: 'suspended' });
  assert.equal((await call('GET', '/me', undefined, lena)).status, 401);
  assert.equal((await call('POST', '/login', { email: 'lena@lendwell.example', password: 'lena-long-password' }, '')).status, 401);
});

test('managers define user types and hand out only what they have', async () => {
  const perms = (await call('GET', '/permissions')).data;
  assert.ok(perms.groups.length >= 6);
  const junior = await call('POST', '/roles', { name: 'Junior negotiator', description: '', permissions: ['files.view', 'files.edit'], scope: 'own', classes: [], hidden: ['contact'] });
  assert.equal(junior.status, 201);
  const team = (await call('POST', '/teams', { name: 'Motor team' })).data;
  const roles = (await call('GET', '/roles')).data;
  const leader = roles.find((role: any) => role.key === 'team_leader');

  const tl = await call('POST', '/users', { email: 'tl@example.com', name: 'Tendai Leader', roleId: leader.id, teamId: team.id, password: 'leader-long-password' });
  assert.equal(tl.status, 201);
  const tlCookie = await signIn('tl@example.com', 'leader-long-password');

  // A team leader cannot create user types, cannot hand out a permission they lack, and cannot touch an Owner.
  assert.equal((await call('POST', '/roles', { name: 'Mine', permissions: ['files.view'], scope: 'own' }, tlCookie)).status, 403);
  const officer = roles.find((role: any) => role.key === 'officer');
  const tooMuch = await call('POST', '/users', { email: 'x@example.com', name: 'X', roleId: officer.id }, tlCookie);
  assert.equal(tooMuch.status, 403);
  assert.match(tooMuch.data.error, /files\.receive/);
  const me = (await call('GET', '/me')).data;
  assert.equal((await call('PATCH', `/users/${me.id}`, { active: false }, tlCookie)).status, 403);

  // What they may give, they can: the new person joins their team and reports to them, and gets a one-time link.
  const added = await call('POST', '/users', { email: 'jn@example.com', name: 'June Negotiator', roleId: junior.data.id }, tlCookie);
  assert.equal(added.status, 201);
  assert.equal(added.data.teamId, team.id);
  assert.equal(added.data.managerId, tl.data.id);
  assert.match(added.data.inviteLink, /\/invite\//);
  assert.ok(mail.some((raw) => raw.includes('jn@example.com') && raw.includes('/invite/')), 'the invitation is emailed');
  const outsider = (await call('POST', '/users', { email: 'out@example.com', name: 'Outside', roleId: junior.data.id, password: 'outside-long-password' })).data;
  assert.equal((await call('PATCH', `/users/${outsider.id}`, { title: 'Moved' }, tlCookie)).status, 403, 'only people below them');
  assert.equal((await call('PATCH', `/users/${added.data.id}`, { title: 'Negotiator' }, tlCookie)).status, 200);
  assert.equal((await call('PUT', `/roles/${leader.id}`, { ...leader, permissions: [...leader.permissions, 'roles.manage'] }, tlCookie)).status, 403, 'nobody raises their own access');

  // The junior sees only what is theirs, with contact details hidden, and none of the management areas.
  const token = added.data.inviteLink.split('/').pop();
  const jn = (await call('POST', `/invite/${token}`, { password: 'june-long-password' }, '')).cookie;
  const file = (await call('POST', '/claims', { contact_email: 'client@example.com', claimant_name: 'Rudo Client' })).data;
  assert.equal((await call('GET', `/claims/${file.id}`, undefined, jn)).status, 404);
  assert.equal((await call('GET', '/users', undefined, jn)).status, 403);
  assert.equal((await call('POST', '/claims', {}, jn)).status, 403);
  const refused = await call('POST', `/claims/${file.id}/assign`, { userId: added.data.id });
  assert.equal(refused.status, 409, 'an incomplete file needs a reason to be allocated');
  assert.equal((await call('POST', `/claims/${file.id}/assign`, { userId: added.data.id, override: true, reason: 'Urgent' })).status, 200);
  const seen = await call('GET', `/claims/${file.id}`, undefined, jn);
  assert.equal(seen.status, 200);
  assert.equal(seen.data.contactEmail, 'Hidden');
  assert.equal(seen.data.status, 'in_progress', 'opening an allocated file picks it up');
  const list = (await call('GET', '/claims', undefined, jn)).data;
  assert.deepEqual(list.map((row: any) => row.id), [file.id]);
  assert.equal(list[0].contactEmail, 'Hidden');
  // The team leader sees their team's work.
  assert.ok((await call('GET', '/claims', undefined, tlCookie)).data.some((row: any) => row.id === file.id));

  // A changed user type takes effect at once, and is audited.
  const updated = await call('PUT', `/roles/${junior.data.id}`, { name: 'Junior negotiator', description: '', permissions: ['files.view'], scope: 'own', classes: [], hidden: ['contact'] });
  assert.equal(updated.status, 200);
  assert.equal((await call('PATCH', `/claims/${file.id}`, { notes: 'mine' }, jn)).status, 403, 'a change to a user type applies to everyone with it straight away');
  assert.ok((await call('GET', '/audit')).data.some((row: any) => row.action === 'Changed a user type' && /Removed: files\.edit/.test(row.detail)));
});

test('email is sorted into new files, correspondence and a queue for people', async () => {
  const first = await withOrg('org_default', () => ingestEmail(email('n1', 'New accident claim', 'new@broker.example')));
  assert.ok(first?.claimRef);
  const file = (await call('GET', `/claims?q=${first!.claimRef}`)).data[0];

  // A reply in the thread, or quoting the reference, attaches to the same file and opens nothing new.
  const before = (await call('GET', '/claims')).data.length;
  const reply = await ingestEmail(email('n2', `More documents ${first!.claimRef}`, 'someone@else.example'));
  assert.equal(reply?.claimRef, first!.claimRef);
  const threaded = await ingestEmail(email('n3', 'Re: New accident claim', 'new@broker.example', 'See attached.', ['In-Reply-To: <n1@x>']));
  assert.equal(threaded?.claimRef, first!.claimRef);
  assert.equal((await call('GET', '/claims')).data.length, before);
  const detail = (await call('GET', `/claims/${file.id}?refresh=1`)).data;
  assert.equal(detail.correspondence.filter((row: any) => row.classification === 'correspondence').length, 2);

  // A registration that two open files share is not guessed: it waits for a person, with both files offered.
  const one = (await call('POST', '/claims', { vehicle_reg: 'ABC 777 GP' })).data;
  const two = (await call('POST', '/claims', { vehicle_reg: 'ABC777GP' })).data;
  const unsure = await ingestEmail(email('n4', 'Re: the car ABC777GP', 'other@x.example'));
  assert.equal(unsure?.waiting, true);
  const queue = (await call('GET', '/inbound')).data;
  const item = queue.find((row: any) => row.subject.includes('ABC777GP'));
  assert.ok(item);
  assert.deepEqual(item.candidates.map((cand: any) => cand.claimId).sort(), [one.id, two.id].sort());
  assert.equal((await call('GET', '/meta')).data.counts.waitingToSort >= 1, true);
  const resolved = await call('POST', `/inbound/${item.id}/resolve`, { kind: 'attach', claimId: two.id });
  assert.equal(resolved.status, 200);
  assert.equal((await call('POST', `/inbound/${item.id}/resolve`, { kind: 'ignore' })).status, 409, 'sorted once');
  await until(async () => (await call('GET', `/claims/${two.id}?refresh=1`)).data.documents.length === 1, 'the held document arrives');

  // Mail with nothing in it for anyone is left alone.
  assert.equal(await ingestEmail(email('n5', 'Our newsletter', 'news@shop.example', 'Sale!', [], false)), null);

  // Two files opened for one matter can be merged.
  const merged = await call('POST', `/claims/${one.id}/merge`, { into: two.id });
  assert.equal(merged.status, 200);
  assert.equal((await call('GET', `/claims/${one.id}`)).status, 404);
});

test('a file waits for its documents, a request goes out, and the complete file is allocated by load', async () => {
  // A one-document checklist, so the fake AI can complete it.
  const simple = (await call('POST', '/classes', { name: 'Simple' })).data;
  await call('PUT', `/classes/${simple.id}/checklist`, [{ type: 'claim_form', required: true }]);
  const roles = (await call('GET', '/roles')).data;
  const officer = roles.find((role: any) => role.key === 'officer');
  const busy = (await call('POST', '/users', { email: 'busy@example.com', name: 'Busy Officer', roleId: officer.id, password: 'busy-long-password', skills: [simple.id] })).data;
  const free = (await call('POST', '/users', { email: 'free@example.com', name: 'Free Officer', roleId: officer.id, password: 'free-long-password', skills: [simple.id] })).data;
  const away = (await call('POST', '/users', { email: 'away@example.com', name: 'Away Officer', roleId: officer.id, password: 'away-long-password', skills: [simple.id] })).data;
  await call('PATCH', `/users/${away.id}`, { available: false });
  // Busy already holds a file.
  const held = (await call('POST', '/claims', { class_id: simple.id })).data;
  await call('POST', `/claims/${held.id}/assign`, { userId: busy.id, override: true, reason: 'Set-up' });

  const rules = (await call('GET', '/allocation')).data.rules;
  assert.equal((await call('PUT', '/allocation/rules', { ...rules, enabled: true })).status, 200);

  const claim = (await call('POST', '/claims', { class_id: simple.id, contact_email: 'client@example.com' })).data;
  assert.equal(claim.status, 'validating');
  assert.ok((await call('GET', '/validation')).data.some((row: any) => row.id === claim.id));
  const draft = claim.requests[0];
  assert.equal(draft.status, 'draft');
  assert.ok(draft.items.length === 1);

  // Approval is needed by default; then it is really sent, with the upload link.
  mail.length = 0;
  const sent = await call('POST', `/requests/${draft.id}/send`, {});
  assert.equal(sent.status, 200);
  assert.equal(sent.data.status, 'sent');
  // Other mail (such as the notice to the person given a file) may arrive too; exactly one goes to the client.
  const toClient = mail.filter((message) => /client@example\.com/.test(message));
  assert.equal(toClient.length, 1);

  await call('POST', `/claims/${claim.id}/documents`, upload(['form.pdf', PDF('form')]));
  const done = await until(async () => {
    const now = (await call('GET', `/claims/${claim.id}?refresh=1`)).data;
    return now.assignedTo ? now : undefined;
  }, 'the complete file is allocated');
  assert.equal(done.requests[0].status, 'fulfilled', 'the request closes when everything arrives');
  assert.equal(done.assignedTo.id, free.id, 'the least loaded available person gets it');
  assert.match(done.assignmentReason, /lightest load/);

  // Correspondence on it never adds to anyone's load.
  const board = async () => (await call('GET', '/allocation')).data.people.find((person: any) => person.id === free.id).open;
  const loadBefore = await board();
  await ingestEmail(email('c1', `Another copy for ${done.ref}`));
  assert.equal(await board(), loadBefore);

  // Allocation is audited, and a person can always take a file back.
  const trail = (await call('GET', `/audit?claim=${done.ref}`)).data;
  assert.ok(trail.some((row: any) => /Allocated/.test(row.action) && row.actor === 'ClaimsFlow allocation'));
  assert.equal((await call('POST', `/claims/${claim.id}/assign`, { userId: busy.id, reason: 'Knows the client' })).status, 200);
  assert.ok((await call('GET', `/audit?claim=${done.ref}`)).data.some((row: any) => /Reallocated/.test(row.action)));
});
