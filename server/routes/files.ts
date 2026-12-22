import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { maskDetail, maskRow, scopeWhere } from '../access.ts';
import { later } from '../background.ts';
import { claimDetail, claimRows, createClaim, currentIndustry, statusLabels } from '../claims.ts';
import { config } from '../config.ts';
import { all, audit, batch, get, now, orgId, run, type Row } from '../db.ts';
import { documentTypes } from '../doctypes.ts';
import { cleanValues, customFields } from '../fields.ts';
import { streamFile } from '../files.ts';
import { actorName, NOT_ALLOWED, requirePermission, visibleClaim, visibleDocument, type Env } from '../http.ts';
import { industryOf } from '../industries.ts';
import { mergeClaims, TriageProblem } from '../intake.ts';
import { syncClaim } from '../lifecycle.ts';
import { deleteClaim, fileChanged, refreshRuleChecks, removeDocument, reviewFile, startReading } from '../pipeline.ts';
import { claimsCsv, dashboard, workbook } from '../reports.ts';
import { RequestProblem, sendRequest } from '../requests.ts';

export const files = new Hono<Env>();
type Upload = (c: Context, claim: Row, scope: string, origin: string, actor: string) => Promise<Response>;
let takeUploads: Upload;
/** app.ts hands over its upload handler, which the public routes share. */
export const useUploads = (handler: Upload) => (takeUploads = handler);

const detail = async (c: Context<Env>, claim: Row) => c.json(maskDetail(c.get('access'), await claimDetail(claim)));
const reload = (id: string) => get('SELECT * FROM claims WHERE id = ?', id) as Promise<Row>;
const notFound = (c: Context) => c.json({ error: 'File not found.' }, 404);

// ---- Lists. Filters run in SQL on stored columns, a page at a time, newest first. ----
const PAGE = 200;
files.get('/claims', requirePermission('files.view'), async (c) => {
  const access = c.get('access');
  const where = scopeWhere(access);
  const parts = [where.sql, 'c.industry = ?'];
  const args: unknown[] = [...where.args, (await currentIndustry()).id];
  const stage = c.req.query('stage');
  if (stage) { parts.push('c.stage = ?'); args.push(stage); }
  const status = c.req.query('status');
  if (status && status in statusLabels) { parts.push('c.status = ?'); args.push(status); }
  else if (status === 'open') parts.push("c.status <> 'handed_over'");
  const assigned = c.req.query('assigned');
  if (assigned === 'me') { parts.push('c.assigned_to = ?'); args.push(access.user.id); }
  else if (assigned === 'none') parts.push('c.assigned_to IS NULL');
  else if (assigned) { parts.push('c.assigned_to = ?'); args.push(assigned); }
  const due = c.req.query('due');
  if (due === 'overdue') { parts.push("c.status <> 'handed_over' AND c.due_at IS NOT NULL AND c.due_at <= ?"); args.push(now()); }
  else if (due === 'soon') { parts.push("c.status <> 'handed_over' AND c.due_at > ? AND c.due_at <= ?"); args.push(now(), new Date(Date.now() + 864e5).toISOString()); }
  const q = (c.req.query('q') ?? '').trim();
  if (q) {
    const compactQ = q.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const words = q.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 6);
    const fts = words.length ? words.map((word) => `"${word.replaceAll('"', '')}"*`).join(' ') : '';
    const like = `%${compactQ}%`;
    parts.push(`(${fts ? 'c.rowid IN (SELECT rowid FROM claims_fts WHERE claims_fts MATCH ?) OR ' : ''}replace(c.ref, '-', '') LIKE ? OR c.reference_norm LIKE ? OR c.subject_norm LIKE ?)`);
    args.push(...(fts ? [fts] : []), like, like, like);
  }
  const before = c.req.query('before');
  if (before) {
    const [at, id] = before.split('|');
    parts.push('(c.updated_at, c.id) < (?, ?)');
    args.push(at, id ?? '');
  }
  const limit = Math.min(Number(c.req.query('limit')) || PAGE, 500);
  const rows = await all(`SELECT c.* FROM claims c WHERE ${parts.join(' AND ')} ORDER BY c.updated_at DESC, c.id DESC LIMIT ?`, ...args, limit + 1);
  const page = rows.slice(0, limit);
  if (rows.length > limit) c.header('X-Next-Cursor', `${page.at(-1)!.updated_at}|${page.at(-1)!.id}`);
  return c.json((await claimRows(page)).map((row) => maskRow(access, row)));
});

const date = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, 'Use a full date.');
const ClaimInput = z.object({
  class_id: z.string().nullable(), claimant_name: z.string().max(200), contact_email: z.union([z.literal(''), z.string().email('Enter a valid email address.')]), contact_phone: z.string().max(40),
  policy_number: z.string().max(100), vehicle_reg: z.string().max(40), policy_start: date, policy_end: date, loss_date: date,
  source: z.string().max(200), notes: z.string().max(4000), custom: z.record(z.string(), z.unknown()),
}).partial();

const classInOrg = async (id: string | null | undefined) => !id || Boolean(await get('SELECT 1 AS x FROM classes WHERE id = ? AND org_id = ?', id, orgId()));

files.post('/claims', requirePermission('files.create'), async (c) => {
  const input = ClaimInput.parse(await c.req.json());
  if (!(await classInOrg(input.class_id))) return c.json({ error: 'Choose a type from the list.' }, 400);
  const { custom, ...details } = input;
  let values: Record<string, string> = {};
  if (custom) {
    const checked = cleanValues(await customFields(), custom, {});
    if ('problem' in checked) return c.json({ error: checked.problem }, 400);
    values = checked.values;
  }
  const claim = await createClaim(details, actorName(c));
  if (Object.keys(values).length) await run('UPDATE claims SET custom_json = ? WHERE id = ?', JSON.stringify(values), claim.id);
  await syncClaim(claim.id);
  return c.json(maskDetail(c.get('access'), await claimDetail(await reload(claim.id))), 201);
});

files.get('/claims/:id', requirePermission('files.view'), async (c) => {
  let claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  if (!c.req.query('refresh')) {
    await audit(actorName(c), `Viewed ${industryOf(claim).words.file}`, claim.ref);
    // The person it was allocated to has now picked it up.
    if (claim.assigned_to === c.get('user').id && claim.status === 'allocated') {
      await run("UPDATE claims SET status = 'in_progress' WHERE id = ?", claim.id);
      claim = await reload(claim.id);
    }
  }
  return detail(c, claim);
});

files.patch('/claims/:id', requirePermission('files.edit'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  const input = ClaimInput.parse(await c.req.json());
  if (!(await classInOrg(input.class_id))) return c.json({ error: 'Choose a type from the list.' }, 400);
  // Someone who cannot see a detail cannot change it either.
  const access = c.get('access');
  if (access.hidden.has('contact')) {
    delete input.contact_email;
    delete input.contact_phone;
  }
  const { custom, ...rest } = input;
  if (custom) {
    // A value hidden from this person cannot be changed by them either.
    const fields = (await customFields()).filter((field) => !field.sensitive || !access.hidden.has(field.sensitive));
    const checked = cleanValues(fields, custom, JSON.parse(claim.custom_json || '{}'));
    if ('problem' in checked) return c.json({ error: checked.problem }, 400);
    await run('UPDATE claims SET custom_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(checked.values), now(), claim.id);
    await audit(actorName(c), `Edited ${industryOf(claim).words.file} details`, claim.ref, Object.keys(custom).join(', '));
  }
  const keys = Object.keys(rest) as (keyof typeof rest)[];
  if (keys.length) {
    await run(`UPDATE claims SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((key) => rest[key] ?? null), now(), claim.id);
    await audit(actorName(c), `Edited ${industryOf(claim).words.file} details`, claim.ref, keys.join(', '));
    await refreshRuleChecks(claim.id);
  }
  return detail(c, await reload(claim.id));
});

files.delete('/claims/:id', requirePermission('files.delete'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  await deleteClaim(claim);
  await audit(actorName(c), `Deleted ${industryOf(claim).words.file} and its documents`, claim.ref);
  return c.json({ ok: true });
});

files.post('/claims/:id/documents', requirePermission('documents.upload'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  return takeUploads(c, claim, `claim-${claim.id}`, 'upload', actorName(c));
});

files.post('/claims/:id/review', requirePermission('files.edit', 'documents.upload'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  if (!config.aiConfigured) return c.json({ error: 'The AI is not connected yet. A manager needs to add the key.' }, 409);
  later(reviewFile(claim.id));
  await audit(actorName(c), 'Asked for the file to be reviewed again', claim.ref);
  return c.json({ ok: true });
});

files.post('/claims/:id/handover', requirePermission('files.handover'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  const handover = z.object({ handedOver: z.boolean() }).parse(await c.req.json()).handedOver;
  await run('UPDATE claims SET handed_over_at = ?, updated_at = ? WHERE id = ?', handover ? now() : null, now(), claim.id);
  await audit(actorName(c), handover ? `Handed file to ${industryOf(claim).words.officer}` : 'Reopened file', claim.ref);
  await syncClaim(claim.id);
  return detail(c, await reload(claim.id));
});

files.post('/claims/:id/portal', requirePermission('files.edit'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  await run('UPDATE claims SET portal_token = ? WHERE id = ?', token, claim.id);
  await audit(actorName(c), 'Replaced upload link', claim.ref);
  return detail(c, await reload(claim.id));
});

const Draft = z.object({ subject: z.string().min(1, 'Add a subject.').max(300), body: z.string().min(1, 'Write the email first.').max(10000) });

files.put('/claims/:id/draft', requirePermission('requests.send'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  const draft = Draft.parse(await c.req.json());
  await run('UPDATE claims SET draft_subject = ?, draft_body = ?, draft_edited = 1 WHERE id = ?', draft.subject, draft.body, claim.id);
  await run("UPDATE document_requests SET subject = ?, body = ?, edited = 1, updated_at = ? WHERE claim_id = ? AND status IN ('draft','approved')", draft.subject, draft.body, now(), claim.id);
  await audit(actorName(c), 'Edited the request email', claim.ref);
  return detail(c, await reload(claim.id));
});

// Nothing goes out until a person presses this. `viaOwnEmail` records a request sent from the handler's own mail app.
files.post('/claims/:id/draft/approve', requirePermission('requests.send'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return notFound(c);
  const body = Draft.extend({ to: z.string().email('Enter a valid email address.'), viaOwnEmail: z.boolean() }).parse(await c.req.json());
  if (c.get('access').hidden.has('contact') && body.to === 'Hidden') return c.json({ error: NOT_ALLOWED }, 403);
  let request = await get("SELECT * FROM document_requests WHERE claim_id = ? AND status IN ('draft','approved') ORDER BY created_at DESC LIMIT 1", claim.id);
  if (!request) {
    const id = crypto.randomUUID();
    const missing = JSON.parse(claim.missing_json || '[]');
    await run(`INSERT INTO document_requests (id, org_id, claim_id, items_json, recipient, subject, body, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
      id, claim.org_id, claim.id, JSON.stringify(missing), body.to, body.subject, body.body, actorName(c), now(), now());
    request = await get('SELECT * FROM document_requests WHERE id = ?', id);
  }
  await run('UPDATE document_requests SET recipient = ?, subject = ?, body = ?, edited = 1 WHERE id = ?', body.to, body.subject, body.body, request!.id);
  await run('UPDATE claims SET draft_subject = ?, draft_body = ?, draft_edited = 1 WHERE id = ?', body.subject, body.body, claim.id);
  try {
    await sendRequest(request!.id, actorName(c), body.viaOwnEmail ? 'own' : 'email');
  } catch (error) {
    if (error instanceof RequestProblem) return c.json({ error: error.message }, 409);
    console.error(error);
    return c.json({ error: 'The email could not be sent. Check the mail settings, or send it from your own email.' }, 502);
  }
  await run('UPDATE claims SET contact_email = ? WHERE id = ?', body.to, claim.id);
  return detail(c, await reload(claim.id));
});

/** One file opened twice: everything moves onto the other one. */
files.post('/claims/:id/merge', requirePermission('intake.merge'), async (c) => {
  const from = await visibleClaim(c, c.req.param('id'));
  const { into } = z.object({ into: z.string() }).parse(await c.req.json());
  const target = await visibleClaim(c, into);
  if (!from || !target) return notFound(c);
  try {
    const merged = await mergeClaims(from.id, target.id, actorName(c));
    return detail(c, await reload(merged.id));
  } catch (error) {
    if (error instanceof TriageProblem) return c.json({ error: error.message }, 400);
    throw error;
  }
});

// ---- Documents ----
files.get('/documents/:id/file', requirePermission('files.view'), async (c) => {
  const doc = await visibleDocument(c, c.req.param('id'));
  if (!doc) return c.json({ error: 'Document not found.' }, 404);
  await audit(actorName(c), 'Opened document', doc.ref, doc.filename);
  const name = doc.filename.replace(/[^\w.\- ]/g, '_');
  return c.body(await streamFile(doc.id), 200, {
    'Content-Type': doc.mime,
    'Content-Disposition': `${/^(application\/pdf|image\/(jpeg|png|webp)|text\/plain)$/.test(doc.mime) ? 'inline' : 'attachment'}; filename="${name}"`,
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; object-src 'self'; frame-ancestors 'self'",
  });
});

files.patch('/documents/:id', requirePermission('documents.retype'), async (c) => {
  const doc = await visibleDocument(c, c.req.param('id'));
  if (!doc) return c.json({ error: 'Document not found.' }, 404);
  const body = z.object({
    docType: z.string().refine((value) => value in documentTypes, 'Choose a label from the list.').optional(),
    field: z.object({ index: z.number().int().min(0), value: z.string().max(500) }).optional(),
  }).parse(await c.req.json());
  const user = actorName(c);
  if (body.docType) {
    await run("UPDATE documents SET doc_type = ?, type_set_by = 'person', status = CASE WHEN status = 'failed' THEN 'done' ELSE status END, error = CASE WHEN status = 'failed' THEN '' ELSE error END WHERE id = ?", body.docType, doc.id);
    await audit(user, 'Corrected document label', doc.ref, `${doc.filename}: ${documentTypes[body.docType]}`);
  }
  if (body.field) {
    const fields = JSON.parse(doc.fields_json);
    const field = fields[body.field.index];
    if (!field) return c.json({ error: 'That detail no longer exists.' }, 404);
    const { fieldHidden } = await import('../access.ts');
    if (fieldHidden(c.get('access'), field.key)) return c.json({ error: NOT_ALLOWED }, 403);
    await audit(user, 'Corrected extracted detail', doc.ref, `${field.label}: "${field.value}" to "${body.field.value}"`);
    Object.assign(field, { value: body.field.value, confidence: 'high', corrected: true });
    await run('UPDATE documents SET fields_json = ? WHERE id = ?', JSON.stringify(fields), doc.id);
  }
  await fileChanged(doc.claim_id);
  return detail(c, await reload(doc.claim_id));
});

files.post('/documents/:id/retry', requirePermission('documents.upload', 'documents.retype'), async (c) => {
  const doc = await visibleDocument(c, c.req.param('id'));
  if (!doc) return c.json({ error: 'Document not found.' }, 404);
  await run("UPDATE documents SET status = 'queued', error = '' WHERE id = ?", doc.id);
  await audit(actorName(c), 'Asked for a document to be read again', doc.ref, doc.filename);
  startReading();
  return detail(c, await reload(doc.claim_id));
});

files.delete('/documents/:id', requirePermission('documents.delete'), async (c) => {
  const doc = await visibleDocument(c, c.req.param('id'));
  if (!doc) return c.json({ error: 'Document not found.' }, 404);
  await removeDocument(doc);
  await audit(actorName(c), 'Removed document', doc.ref, doc.filename);
  await fileChanged(doc.claim_id);
  return detail(c, await reload(doc.claim_id));
});

files.patch('/flags/:id', requirePermission('flags.resolve'), async (c) => {
  const where = scopeWhere(c.get('access'));
  const flag = await get(`SELECT f.*, c.ref FROM flags f JOIN claims c ON c.id = f.claim_id WHERE f.id = ? AND ${where.sql}`, c.req.param('id'), ...where.args);
  if (!flag) return c.json({ error: 'Flag not found.' }, 404);
  const body = z.object({ status: z.enum(['open', 'dismissed', 'resolved']), note: z.string().max(1000).default('') }).parse(await c.req.json());
  const user = actorName(c);
  await run('UPDATE flags SET status = ?, note = ?, resolved_by = ? WHERE id = ?', body.status, body.note, body.status === 'open' ? null : user, flag.id);
  await audit(user, `Marked flag ${body.status}`, flag.ref, `${flag.title}${body.note ? `. Note: ${body.note}` : ''}`);
  await syncClaim(flag.claim_id);
  return detail(c, await reload(flag.claim_id));
});

// ---- Reports and exports, within what the person may see ----
files.get('/dashboard', requirePermission('reports.view', 'files.view'), async (c) => c.json(await dashboard(c.get('access'))));

const dated = () => new Date().toISOString().slice(0, 10);
files.get('/export/claims.csv', requirePermission('files.export'), async (c) => {
  await audit(actorName(c), `Exported ${(await currentIndustry()).words.files}`, null, 'CSV');
  return c.body(`\uFEFF${await claimsCsv(c.get('access'))}`, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="claimsflow-${dated()}.csv"` });
});
files.get('/export/claims.xlsx', requirePermission('files.export'), async (c) => {
  await audit(actorName(c), `Exported ${(await currentIndustry()).words.files}`, null, 'Excel');
  return c.body(new Uint8Array(await workbook(c.get('access'))), 200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="claimsflow-${dated()}.xlsx"`,
  });
});

// ---- Checklists ----
files.get('/classes', async (c) => {
  const [classes, items] = await Promise.all([
    all('SELECT id, name FROM classes WHERE org_id = ? AND industry = ? ORDER BY name', orgId(), (await currentIndustry()).id),
    all('SELECT i.class_id, i.doc_type AS type, i.required FROM checklist_items i JOIN classes k ON k.id = i.class_id WHERE k.org_id = ? ORDER BY i.position', orgId()),
  ]);
  return c.json(classes.map((row) => ({
    ...row,
    items: items.filter((item) => item.class_id === row.id).map((item) => ({ type: item.type, required: Boolean(item.required) })),
  })));
});

files.post('/classes', requirePermission('checklists.manage'), async (c) => {
  const { name } = z.object({ name: z.string().trim().min(2, 'Give it a name.').max(80) }).parse(await c.req.json());
  const industry = (await currentIndustry()).id;
  if (await get('SELECT 1 AS x FROM classes WHERE org_id = ? AND industry = ? AND lower(name) = lower(?)', orgId(), industry, name)) return c.json({ error: 'That name is already in use.' }, 409);
  const id = crypto.randomUUID();
  await run('INSERT INTO classes (id, org_id, name, industry) VALUES (?, ?, ?, ?)', id, orgId(), name, industry);
  await audit(actorName(c), 'Added checklist', null, name, 'checklist');
  return c.json({ id, name, items: [] }, 201);
});

files.put('/classes/:id/checklist', requirePermission('checklists.manage'), async (c) => {
  const cls = await get('SELECT * FROM classes WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!cls) return c.json({ error: 'Class not found.' }, 404);
  const items = z.array(z.object({ type: z.string().refine((value) => value in documentTypes), required: z.boolean() })).parse(await c.req.json());
  await batch([
    ['DELETE FROM checklist_items WHERE class_id = ?', cls.id],
    ...items.map((item, position): [string, ...unknown[]] => ['INSERT INTO checklist_items (class_id, doc_type, required, position) VALUES (?, ?, ?, ?)', cls.id, item.type, item.required ? 1 : 0, position]),
  ]);
  await audit(actorName(c), 'Changed checklist', null, cls.name, 'checklist');
  // What counts as missing has changed for every open file of this type.
  for (const row of await all("SELECT id FROM claims WHERE org_id = ? AND class_id = ? AND status <> 'handed_over'", orgId(), cls.id)) later(syncClaim(row.id));
  return c.json({ ok: true });
});
