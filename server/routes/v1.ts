import { createHash } from 'node:crypto';
import { meter } from '../platform.ts';
import { Hono, type Context, type Next } from 'hono';
import { z } from 'zod';
import { recentAttempts, noteAttempt } from '../auth.ts';
import { claimDetail, createClaim } from '../claims.ts';
import { all, audit, get, now, run, withOrg, type Row } from '../db.ts';
import { syncClaim } from '../lifecycle.ts';
import { fileEvent } from '../webhooks.ts';

/**
 * The API other systems use, with a key from Settings → Integrations: `Authorization: Bearer cf_…`. Each key belongs to
 * one organisation and sees all of its files. Keys are kept only as hashes. 120 requests a minute per key.
 *
 *   GET  /api/v1/files?status=&updated_since=&cursor=&limit=   files, newest change first
 *   GET  /api/v1/files/:ref                                     one file, with checklist, documents and extracted details
 *   POST /api/v1/files                                          open a file          (write)
 *   POST /api/v1/files/:ref/notes                               add a note           (write)
 */
type V1Env = { Variables: { key: Row } };
export const v1 = new Hono<V1Env>();

const keyAuth = async (c: Context<V1Env>, next: Next) => {
  const token = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token.startsWith('cf_')) return c.json({ error: 'Send an API key as: Authorization: Bearer cf_…' }, 401);
  const key = await get('SELECT k.* FROM api_keys k JOIN organisations o ON o.id = k.org_id WHERE k.key_hash = ? AND k.revoked_at IS NULL AND o.status = ?',
    createHash('sha256').update(token).digest('hex'), 'active');
  if (!key) return c.json({ error: 'That API key is not valid, or was revoked.' }, 401);
  if ((await recentAttempts(`api:${key.id}`, 60_000)) >= 120) return c.json({ error: 'Too many requests. Wait a minute.' }, 429);
  await noteAttempt(`api:${key.id}`);
  if (!key.last_used_at || Date.now() - Date.parse(key.last_used_at) > 60_000) await run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', now(), key.id);
  c.set('key', key);
  await meter('api_calls', 1, key.org_id);
  await withOrg(key.org_id, () => next());
};
const needs = (scope: 'read' | 'write') => async (c: Context<V1Env>, next: Next) => {
  if (!(JSON.parse(c.get('key').scopes_json) as string[]).includes(scope)) return c.json({ error: `This key cannot ${scope}.` }, 403);
  await next();
};

v1.use('*', keyAuth);
v1.onError((error, c) => {
  if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? 'Check the request.' }, 400);
  console.error(error);
  return c.json({ error: 'Something went wrong on our side.' }, 500);
});

const fileByRef = (orgId: string, ref: string) => get('SELECT * FROM claims WHERE org_id = ? AND ref = ?', orgId, ref.toUpperCase());

v1.get('/files', needs('read'), async (c) => {
  const key = c.get('key');
  const parts = ['org_id = ?'];
  const args: unknown[] = [key.org_id];
  const status = c.req.query('status');
  if (status) { parts.push('status = ?'); args.push(status); }
  const since = c.req.query('updated_since');
  if (since) { parts.push('updated_at > ?'); args.push(since); }
  const cursor = c.req.query('cursor');
  if (cursor) { const [at, id] = cursor.split('|'); parts.push('(updated_at, id) < (?, ?)'); args.push(at, id ?? ''); }
  const limit = Math.min(Number(c.req.query('limit')) || 100, 500);
  const rows = await all(`SELECT * FROM claims WHERE ${parts.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT ?`, ...args, limit + 1);
  const page = rows.slice(0, limit);
  return c.json({
    data: page.map((row) => ({ ...fileEvent(row), createdAt: row.created_at, updatedAt: row.updated_at, custom: JSON.parse(row.custom_json || '{}') })),
    next: rows.length > limit ? `${page.at(-1)!.updated_at}|${page.at(-1)!.id}` : null,
  });
});

v1.get('/files/:ref', needs('read'), async (c) => {
  const claim = await fileByRef(c.get('key').org_id, c.req.param('ref')!);
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const detail = await claimDetail(claim);
  return c.json({
    ...fileEvent(claim), createdAt: claim.created_at, updatedAt: claim.updated_at, statusLabel: detail.statusLabel,
    assignedTo: detail.assignedTo, dueAt: detail.dueAt, custom: detail.custom, missing: detail.checklist.filter((i) => i.required && !i.documentIds.length).map((i) => i.label),
    summary: detail.summary?.overview ?? null,
    documents: detail.documents.map((doc) => ({ id: doc.id, filename: doc.filename, type: doc.docType, status: doc.status, createdAt: doc.createdAt, fields: doc.fields })),
    flags: detail.flags.map((flag) => ({ title: flag.title, severity: flag.severity, status: flag.status })),
  });
});

v1.post('/files', needs('write'), async (c) => {
  const key = c.get('key');
  const body = z.object({
    person: z.string().max(200).default(''), reference: z.string().max(100).default(''), subject: z.string().max(40).default(''),
    contactEmail: z.union([z.literal(''), z.string().email()]).default(''), source: z.string().max(200).default(''), notes: z.string().max(4000).default(''),
  }).parse(await c.req.json());
  const claim = await createClaim({ claimant_name: body.person, policy_number: body.reference, vehicle_reg: body.subject, contact_email: body.contactEmail, source: body.source || key.name, notes: body.notes }, `API: ${key.name}`);
  await syncClaim(claim.id);
  return c.json(fileEvent((await get('SELECT * FROM claims WHERE id = ?', claim.id))!), 201);
});

v1.post('/files/:ref/notes', needs('write'), async (c) => {
  const key = c.get('key');
  const claim = await fileByRef(key.org_id, c.req.param('ref')!);
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const { body } = z.object({ body: z.string().trim().min(1).max(5000) }).parse(await c.req.json());
  const id = crypto.randomUUID();
  await run("INSERT INTO notes (id, org_id, claim_id, author_id, author, body, mentions_json, created_at) VALUES (?, ?, ?, NULL, ?, ?, '[]', ?)", id, key.org_id, claim.id, `API: ${key.name}`, body, now());
  await audit(`API: ${key.name}`, 'Added a note', claim.ref, '', 'file');
  return c.json({ id }, 201);
});
