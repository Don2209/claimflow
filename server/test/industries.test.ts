import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startFakeAi } from './fake-ai.ts';

const dataDir = mkdtempSync(join(tmpdir(), 'claimsflow-industries-'));
Object.assign(process.env, {
  DATA_DIR: dataDir, ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:4317', AI_PROVIDER: 'anthropic',
  ADMIN_EMAIL: 'boss@example.com', ADMIN_PASSWORD: 'correct-horse-battery',
});
const fakeAi = startFakeAi(4317);
const { app } = await import('../app.ts');
const { ensureFirstManager } = await import('../auth.ts');
const { documentTypes } = await import('../doctypes.ts');
const { industries } = await import('../industries.ts');
await ensureFirstManager();

after(() => {
  fakeAi.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const base = { Host: 'localhost', Origin: 'http://localhost' };
let Cookie = '';
const call = async (method: string, path: string, body?: unknown): Promise<any> =>
  (await app.request(`/api${path}`, { method, headers: { ...base, Cookie, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
const signIn = async (email: string) => {
  const reply = await app.request('/api/login', { method: 'POST', headers: { ...base, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'correct-horse-battery' }) });
  return (reply.headers.get('set-cookie') ?? '').split(';')[0];
};
Cookie = await signIn('boss@example.com');

async function fileWith(...names: string[]): Promise<any> {
  const file = await call('POST', '/claims', {});
  const form = new FormData();
  for (const name of names) form.append('files', new File([new TextEncoder().encode(`%PDF-1.4 ${name}`)], name));
  await app.request(`/api/claims/${file.id}/documents`, { method: 'POST', headers: { ...base, Cookie }, body: form });
  for (let i = 0; i < 100; i += 1) {
    const now = await call('GET', `/claims/${file.id}?refresh=1`);
    if (now.stage !== 'reading') return now;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('The file never finished');
}

test('every industry is complete', () => {
  const names = new Set<string>();
  for (const [id, industry] of Object.entries(industries)) {
    assert.equal(industry.id, id);
    for (const type of industry.documents) assert.ok(documentTypes[type], `${id} uses an unknown document: ${type}`);
    for (const [name, items] of Object.entries(industry.checklists)) {
      assert.ok(!names.has(name), `${name} is in two industries`);
      names.add(name);
      for (const { type } of items) assert.ok(industry.documents.includes(type), `${name} needs ${type}, which ${id} does not list`);
    }
    for (const type of Object.keys(industry.freshFor)) assert.ok(industry.documents.includes(type), `${id} dates ${type}, which it does not list`);
    const keys = industry.ai.keys.split(/[^a-z_]+/);
    for (const key of [...industry.valueKeys, ...industry.compare.map((item) => item.key), ...Object.values(industry.fields).flatMap((field) => field?.key ?? [])]) {
      assert.ok(keys.includes(key), `${id} relies on ${key}, but the AI is not told about it`);
    }
    assert.match(industry.ai.never, /^Never /);
  }
});

test('only a manager can change the industry, and only to one that exists', async () => {
  await call('POST', '/users', { email: 'h@example.com', name: 'Handler', role: 'handler', password: 'correct-horse-battery' });
  const manager = Cookie;
  Cookie = await signIn('h@example.com');
  assert.match((await call('PUT', '/settings/industry', { industry: 'legal' })).error, /manager/);
  Cookie = manager;
  assert.ok((await call('PUT', '/settings/industry', { industry: 'spaceflight' })).error);
  assert.equal((await call('GET', '/meta')).industry.id, 'insurance');
});

test('a loan application gets its own words, documents, checks and AI instructions', async () => {
  await call('PUT', '/settings/industry', { industry: 'lending' });
  const meta = await call('GET', '/meta');
  assert.equal(meta.industry.words.desk, 'Loans desk');
  assert.ok(meta.classes.some((item: any) => item.name === 'Personal loan'));
  assert.ok(!meta.classes.some((item: any) => item.name === 'Motor comprehensive'));
  assert.ok(meta.documentTypes.payslip && !meta.documentTypes.police_report);

  const before = fakeAi.requests.length;
  const file = await fileWith('payslip.pdf', 'national id.pdf');
  const titles = file.flags.map((flag: any) => flag.title);
  assert.ok(titles.includes("Applicant's ID number differs across this file"), titles.join('; '));
  assert.ok(titles.includes('ID document has expired'));
  assert.ok(titles.some((title: string) => /^Payslip is \d+ days old$/.test(title)));
  assert.equal(file.insights.value.text, 'USD 5,000.00');
  assert.equal(file.insights.cover, null);

  const sent = fakeAi.requests.slice(before).map((request) => JSON.stringify(request.body));
  assert.ok(sent.some((body) => body.includes('Never recommend approving or declining a loan')));
  assert.ok(sent.every((body) => !/insurance claim|claims handler|claims team/.test(body)));
});

test('each industry keeps its own files and edited checklists', async () => {
  const loans = await call('GET', '/claims');
  const personal = (await call('GET', '/classes')).find((item: any) => item.name === 'Personal loan');
  await call('PUT', `/classes/${personal.id}/checklist`, [{ type: 'payslip', required: true }]);

  await call('PUT', '/settings/industry', { industry: 'insurance' });
  assert.equal((await call('GET', '/claims')).length, 0);
  const claim = await fileWith('form.pdf');
  assert.equal(claim.industry.id, 'insurance');
  assert.equal((await call('GET', '/claims')).length, 1);

  await call('PUT', '/settings/industry', { industry: 'lending' });
  assert.deepEqual((await call('GET', '/claims')).map((row: any) => row.ref), loans.map((row: any) => row.ref));
  assert.equal((await call('GET', '/classes')).find((item: any) => item.name === 'Personal loan').items.length, 1);
  // A file opened by its address still speaks its own industry's language.
  assert.equal((await call('GET', `/claims/${claim.id}`)).industry.words.file, 'claim');
});
