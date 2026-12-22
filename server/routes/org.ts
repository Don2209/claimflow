import { createHash, randomBytes } from 'node:crypto';
import ExcelJS from 'exceljs';
import { Hono } from 'hono';
import { z } from 'zod';
import { scopeWhere, type Access } from '../access.ts';
import { currentIndustry, statusLabels } from '../claims.ts';
import { all, audit, get, now, orgId, run, setSetting, setting } from '../db.ts';
import { customFields, keyFrom, saveCustomFields, type CustomField } from '../fields.ts';
import { actorName, requirePermission, type Env } from '../http.ts';
import { syncClaim } from '../lifecycle.ts';
import { deadlineSettings, saveDeadlineSettings, type Deadlines } from '../sla.ts';
import { checkWebhookUrl, EVENTS, emit } from '../webhooks.ts';

/** Organisation-wide set-up (deadlines, custom fields, branding, security), integrations, and the manager reports. */
export const org = new Hono<Env>();

// ---- Deadlines ----
org.get('/settings/deadlines', requirePermission('settings.manage', 'allocation.rules'), async (c) => c.json(await deadlineSettings()));
org.put('/settings/deadlines', requirePermission('settings.manage'), async (c) => {
  const next = z.object({
    enabled: z.boolean(), defaultHours: z.number().min(0).max(24 * 365), byClass: z.record(z.string(), z.number().min(0).max(24 * 365)),
    workingDaysOnly: z.boolean(), warnAt: z.number().min(0.1).max(0.99),
  }).parse(await c.req.json()) satisfies Deadlines;
  await saveDeadlineSettings(next);
  await audit(actorName(c), 'Changed turnaround targets', null, next.enabled ? `${next.defaultHours} hours by default, ${Object.keys(next.byClass).length} types with their own` : 'Turned off', 'settings');
  for (const row of await all("SELECT id FROM claims WHERE org_id = ? AND status <> 'handed_over' LIMIT 5000", orgId())) await syncClaim(row.id);
  return c.json(next);
});

// ---- Custom fields ----
org.get('/settings/fields', requirePermission('files.view'), async (c) => c.json(await customFields()));
org.put('/settings/fields', requirePermission('settings.manage'), async (c) => {
  const list = z.array(z.object({
    key: z.string().max(40).default(''), label: z.string().trim().min(1, 'Every field needs a name.').max(60),
    type: z.enum(['text', 'number', 'date', 'select', 'yesno']), options: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
    required: z.boolean().default(false), sensitive: z.enum(['', 'identity', 'contact', 'bank', 'money']).default(''), onDesk: z.boolean().default(false),
  })).max(40).parse(await c.req.json());
  const seen = new Set<string>();
  const fields: CustomField[] = list.map((field) => {
    let key = field.key || keyFrom(field.label);
    while (seen.has(key)) key = `${key}_2`;
    seen.add(key);
    return { ...field, key };
  });
  const bad = fields.find((field) => field.type === 'select' && !field.options.length);
  if (bad) return c.json({ error: `Give ${bad.label} some choices.` }, 400);
  await saveCustomFields(fields);
  await audit(actorName(c), 'Changed custom fields', null, fields.map((field) => field.label).join(', ') || 'None', 'settings');
  return c.json(fields);
});

// ---- Branding ----
org.get('/settings/branding', requirePermission('settings.manage'), async (c) => {
  const row = await get('SELECT name, logo, brand_color FROM organisations WHERE id = ?', orgId());
  return c.json({ name: row?.name ?? '', logo: row?.logo ?? '', color: row?.brand_color ?? '' });
});
org.put('/settings/branding', requirePermission('settings.manage'), async (c) => {
  const body = z.object({
    name: z.string().trim().min(2).max(120),
    logo: z.string().max(280_000).refine((v) => !v || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v), 'Use a PNG, JPEG or WebP picture.'),
    color: z.string().refine((v) => !v || /^#[0-9a-fA-F]{6}$/.test(v), 'Use a colour like #1F4E79.'),
  }).parse(await c.req.json());
  await run('UPDATE organisations SET name = ?, logo = ?, brand_color = ? WHERE id = ?', body.name, body.logo, body.color, orgId());
  await audit(actorName(c), 'Changed branding', null, `${body.name}${body.logo ? ', with logo' : ''}${body.color ? `, colour ${body.color}` : ''}`, 'settings');
  return c.json(body);
});

// ---- Security policy ----
org.get('/settings/security', requirePermission('settings.manage'), async (c) => {
  const policy = JSON.parse(await setting('security', '{}')) as { require2fa?: boolean };
  const people = await all('SELECT id, name, email, totp_enabled FROM users WHERE org_id = ? AND active = 1 ORDER BY name', orgId());
  return c.json({ require2fa: Boolean(policy.require2fa), withoutTwoStep: people.filter((p) => !p.totp_enabled).map((p) => ({ id: p.id, name: p.name, email: p.email })), total: people.length });
});
org.put('/settings/security', requirePermission('settings.manage'), async (c) => {
  const { require2fa } = z.object({ require2fa: z.boolean() }).parse(await c.req.json());
  await setSetting('security', JSON.stringify({ require2fa }));
  await audit(actorName(c), require2fa ? 'Required two-step sign-in for everyone' : 'Made two-step sign-in optional', null, '', 'settings');
  return c.json({ require2fa });
});

// ---- API keys ----
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
export const API_SCOPES = { read: 'Read files, documents and extracted details', write: 'Open files and add notes' } as const;

org.get('/integrations/keys', requirePermission('integrations.manage'), async (c) => {
  const rows = await all('SELECT * FROM api_keys WHERE org_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC', orgId());
  return c.json(rows.map((row) => ({ id: row.id, name: row.name, prefix: row.prefix, scopes: JSON.parse(row.scopes_json), createdBy: row.created_by, createdAt: row.created_at, lastUsedAt: row.last_used_at, revokedAt: row.revoked_at })));
});
org.post('/integrations/keys', requirePermission('integrations.manage'), async (c) => {
  const body = z.object({ name: z.string().trim().min(2, 'Name it after the system that will use it.').max(80), scopes: z.array(z.enum(['read', 'write'])).min(1).max(2) }).parse(await c.req.json());
  const secret = `cf_${randomBytes(24).toString('base64url')}`;
  const id = crypto.randomUUID();
  await run('INSERT INTO api_keys (id, org_id, name, prefix, key_hash, scopes_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), body.name, secret.slice(0, 10), hashKey(secret), JSON.stringify(body.scopes), actorName(c), now());
  await audit(actorName(c), 'Created an API key', null, `${body.name} (${body.scopes.join(', ')})`, 'settings');
  return c.json({ id, key: secret }, 201);
});
org.delete('/integrations/keys/:id', requirePermission('integrations.manage'), async (c) => {
  const row = await get('SELECT * FROM api_keys WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Key not found.' }, 404);
  await run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now(), row.id);
  await audit(actorName(c), 'Revoked an API key', null, row.name, 'settings');
  return c.json({ ok: true });
});

// ---- Webhooks ----
const hookView = (row: Record<string, any>) => ({ id: row.id, url: row.url, events: JSON.parse(row.events_json), active: Boolean(row.active), createdBy: row.created_by, createdAt: row.created_at, lastStatus: row.last_status, lastAt: row.last_at });
const Hook = z.object({ url: z.string().max(500), events: z.array(z.enum(Object.keys(EVENTS) as [keyof typeof EVENTS])).max(20), active: z.boolean().default(true) });

org.get('/integrations/webhooks', requirePermission('integrations.manage'), async (c) => {
  const rows = await all('SELECT * FROM webhooks WHERE org_id = ? ORDER BY created_at', orgId());
  return c.json({ events: EVENTS, hooks: rows.map(hookView) });
});
org.post('/integrations/webhooks', requirePermission('integrations.manage'), async (c) => {
  const body = Hook.parse(await c.req.json());
  const problem = await checkWebhookUrl(body.url);
  if (problem) return c.json({ error: problem }, 400);
  if ((await all('SELECT id FROM webhooks WHERE org_id = ?', orgId())).length >= 10) return c.json({ error: 'An organisation can have up to 10 webhooks.' }, 409);
  const id = crypto.randomUUID();
  const secret = `whsec_${randomBytes(24).toString('base64url')}`;
  await run('INSERT INTO webhooks (id, org_id, url, secret, events_json, active, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), body.url, secret, JSON.stringify(body.events), body.active ? 1 : 0, actorName(c), now());
  await audit(actorName(c), 'Added a webhook', null, body.url, 'settings');
  return c.json({ ...hookView((await get('SELECT * FROM webhooks WHERE id = ?', id))!), secret }, 201);
});
org.put('/integrations/webhooks/:id', requirePermission('integrations.manage'), async (c) => {
  const row = await get('SELECT * FROM webhooks WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Webhook not found.' }, 404);
  const body = Hook.parse(await c.req.json());
  const problem = await checkWebhookUrl(body.url);
  if (problem) return c.json({ error: problem }, 400);
  await run('UPDATE webhooks SET url = ?, events_json = ?, active = ? WHERE id = ?', body.url, JSON.stringify(body.events), body.active ? 1 : 0, row.id);
  await audit(actorName(c), 'Changed a webhook', null, body.url, 'settings');
  return c.json(hookView((await get('SELECT * FROM webhooks WHERE id = ?', row.id))!));
});
org.delete('/integrations/webhooks/:id', requirePermission('integrations.manage'), async (c) => {
  const row = await get('SELECT * FROM webhooks WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Webhook not found.' }, 404);
  await run('DELETE FROM webhooks WHERE id = ?', row.id);
  await audit(actorName(c), 'Removed a webhook', null, row.url, 'settings');
  return c.json({ ok: true });
});
org.get('/integrations/webhooks/:id/deliveries', requirePermission('integrations.manage'), async (c) => {
  const rows = await all('SELECT id, event, status, attempts, response, created_at, next_at FROM webhook_deliveries WHERE webhook_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 50', c.req.param('id'), orgId());
  return c.json(rows.map((row) => ({ id: row.id, event: row.event, status: row.status, attempts: Number(row.attempts), response: row.response, at: row.created_at, nextAt: row.next_at })));
});
org.post('/integrations/webhooks/test', requirePermission('integrations.manage'), async (c) => {
  await emit('file.created', { test: true, ref: 'TEST-0000-00000', message: 'A test event from ClaimsFlow. Nothing happened to any file.' });
  return c.json({ ok: true });
});

// ---- Manager reports ----
type Range = { from: string; to: string };
async function overview(access: Access, range: Range) {
  const where = scopeWhere(access);
  const industry = await currentIndustry();
  const base = `FROM claims c WHERE ${where.sql} AND c.industry = ?`;
  const args = [...where.args, industry.id];
  const stamp = now();
  const [byStatus, opened, closed, overdue, perPerson, byClass, weekly, decisions] = await Promise.all([
    all(`SELECT c.status, COUNT(*) AS n ${base} GROUP BY c.status`, ...args),
    get(`SELECT COUNT(*) AS n ${base} AND c.created_at BETWEEN ? AND ?`, ...args, range.from, range.to),
    get(`SELECT COUNT(*) AS n, AVG(julianday(c.handed_over_at) - julianday(c.created_at)) AS days,
           SUM(CASE WHEN c.due_at IS NOT NULL AND c.handed_over_at <= c.due_at THEN 1 ELSE 0 END) AS on_time, SUM(CASE WHEN c.due_at IS NOT NULL THEN 1 ELSE 0 END) AS with_target
         ${base} AND c.handed_over_at BETWEEN ? AND ?`, ...args, range.from, range.to),
    get(`SELECT COUNT(*) AS n ${base} AND c.status <> 'handed_over' AND c.due_at <= ?`, ...args, stamp),
    all(`SELECT u.id, u.name,
           SUM(CASE WHEN c.status IN ('allocated','in_progress') THEN 1 ELSE 0 END) AS open,
           SUM(CASE WHEN c.status IN ('allocated','in_progress') AND c.due_at <= ? THEN 1 ELSE 0 END) AS overdue,
           SUM(CASE WHEN c.handed_over_at BETWEEN ? AND ? THEN 1 ELSE 0 END) AS closed,
           AVG(CASE WHEN c.handed_over_at BETWEEN ? AND ? THEN julianday(c.handed_over_at) - julianday(COALESCE(c.assigned_at, c.created_at)) END) AS days
         FROM claims c JOIN users u ON u.id = c.assigned_to WHERE ${where.sql} AND c.industry = ? GROUP BY u.id ORDER BY u.name`,
      stamp, range.from, range.to, range.from, range.to, ...args),
    all(`SELECT COALESCE(k.name, 'Not chosen') AS name, COUNT(*) AS n,
           SUM(CASE WHEN c.status <> 'handed_over' THEN 1 ELSE 0 END) AS open,
           AVG(CASE WHEN c.handed_over_at IS NOT NULL THEN julianday(c.handed_over_at) - julianday(c.created_at) END) AS days
         FROM claims c LEFT JOIN classes k ON k.id = c.class_id WHERE ${where.sql} AND c.industry = ? AND c.created_at BETWEEN ? AND ? GROUP BY k.name ORDER BY n DESC`,
      ...args, range.from, range.to),
    all(`SELECT week, MIN(day) AS start, SUM(opened) AS opened, SUM(closed) AS closed FROM (
           SELECT strftime('%Y-%W', c.created_at) AS week, substr(c.created_at, 1, 10) AS day, 1 AS opened, 0 AS closed ${base} AND c.created_at BETWEEN ? AND ?
           UNION ALL
           SELECT strftime('%Y-%W', c.handed_over_at), substr(c.handed_over_at, 1, 10), 0, 1 ${base} AND c.handed_over_at BETWEEN ? AND ?
         ) GROUP BY week ORDER BY week`, ...args, range.from, range.to, ...args, range.from, range.to),
    all(`SELECT d.status, d.outcome, COUNT(*) AS n, SUM(d.amount) AS total FROM decisions d JOIN claims c ON c.id = d.claim_id WHERE ${where.sql} AND d.created_at BETWEEN ? AND ? GROUP BY d.status, d.outcome`,
      ...where.args, range.from, range.to),
  ]);
  const money = !access.hidden.has('money');
  const round = (value: unknown) => (value == null ? null : Math.round(Number(value) * 10) / 10);
  return {
    range, industry: industry.words,
    statuses: byStatus.map((row) => ({ status: row.status, label: statusLabels[row.status] ?? row.status, n: Number(row.n) })),
    opened: Number(opened?.n ?? 0), closed: Number(closed?.n ?? 0), averageDays: round(closed?.days),
    onTime: Number(closed?.with_target) ? Math.round((Number(closed?.on_time) / Number(closed?.with_target)) * 100) : null,
    overdue: Number(overdue?.n ?? 0),
    people: perPerson.map((row) => ({ id: row.id, name: row.name, open: Number(row.open), overdue: Number(row.overdue), closed: Number(row.closed), averageDays: round(row.days) })),
    types: byClass.map((row) => ({ name: row.name, n: Number(row.n), open: Number(row.open), averageDays: round(row.days) })),
    weeks: weekly.map((row) => ({ week: row.week, start: row.start, opened: Number(row.opened), closed: Number(row.closed) })),
    decisions: decisions.map((row) => ({ status: row.status, outcome: row.outcome, n: Number(row.n), total: money ? Number(row.total ?? 0) : null })),
  };
}

const rangeFrom = (query: Record<string, string | undefined>): Range => {
  const days = Math.min(Math.max(Number(query.days) || 30, 1), 730);
  const to = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? `${query.to}T23:59:59.999Z` : now();
  const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? `${query.from}T00:00:00.000Z` : new Date(Date.parse(to) - days * 864e5).toISOString();
  return { from, to };
};

org.get('/reports/overview', requirePermission('reports.view'), async (c) => c.json(await overview(c.get('access'), rangeFrom(c.req.query()))));

org.get('/reports/overview.xlsx', requirePermission('reports.view'), async (c) => {
  const data = await overview(c.get('access'), rangeFrom(c.req.query()));
  const book = new ExcelJS.Workbook();
  const sheet = (name: string, head: string[], rows: (string | number | null)[][]) => {
    const ws = book.addWorksheet(name);
    ws.addRow(head).font = { bold: true };
    rows.forEach((row) => ws.addRow(row));
    ws.columns.forEach((column) => (column.width = 20));
  };
  sheet('Summary', ['Measure', 'Value'], [
    ['From', data.range.from.slice(0, 10)], ['To', data.range.to.slice(0, 10)], ['Opened', data.opened], ['Closed', data.closed],
    ['Average days to close', data.averageDays], ['Closed on time (%)', data.onTime], ['Overdue now', data.overdue],
    ...data.statuses.map((row): [string, number] => [`Now ${row.label.toLowerCase()}`, row.n]),
  ]);
  sheet('People', ['Person', 'Open', 'Overdue', 'Closed in period', 'Average days'], data.people.map((p) => [p.name, p.open, p.overdue, p.closed, p.averageDays]));
  sheet('Types', ['Type', 'Opened in period', 'Still open', 'Average days'], data.types.map((t) => [t.name, t.n, t.open, t.averageDays]));
  sheet('Weeks', ['Week starting', 'Opened', 'Closed'], data.weeks.map((w) => [w.start, w.opened, w.closed]));
  await audit(actorName(c), 'Exported the manager report', null, `${data.range.from.slice(0, 10)} to ${data.range.to.slice(0, 10)}`, 'file');
  return new Response(Buffer.from(await book.xlsx.writeBuffer()), {
    headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="claimsflow-report-${data.range.to.slice(0, 10)}.xlsx"` },
  });
});
