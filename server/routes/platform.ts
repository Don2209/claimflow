import { Hono } from 'hono';
import { z } from 'zod';
import { all, audit, count, get, now, platformSetting, run, setPlatformSetting } from '../db.ts';
import { actorName, requirePlatformAdmin, type Env } from '../http.ts';
import { industries } from '../industries.ts';
import { notify } from '../notify.ts';
import { currency, healthFor, invoiceView, limitUse, makeInvoice, month, planFor, plans, planView, revenue, usageFor } from '../platform.ts';
import { activeGrant, enterSupport, grantSupport, grantView, leaveSupport, revokeSupport, SUPPORT_HOURS } from '../support.ts';

/**
 * The super admin portal: every client's health, usage, plan and invoices, revenue, errors and vendors, for the
 * platform administrator only. It shows counts and health, never a client's files; to look inside, support needs the
 * client's own permission.
 */
export const platform = new Hono<Env>();
platform.use('/platform/*', requirePlatformAdmin);

async function clientSummary(org: Record<string, any>) {
  const plan = await planFor(org);
  const usage = await usageFor(org.id);
  const health = await healthFor(org, usage, plan);
  const last = await get('SELECT MAX(at) AS at FROM audit WHERE org_id = ?', org.id);
  const grant = await activeGrant(org.id);
  return {
    id: org.id as string, name: org.name as string, code: org.code as string, industry: industries[org.industry]?.name ?? org.industry, status: org.status as string,
    createdAt: org.created_at as string, trialEndsAt: org.trial_ends_at as string | null, billingEmail: org.billing_email as string, billingNote: org.billing_note as string,
    plan: { id: plan.id, name: plan.name, price: plan.price, internal: plan.internal }, usage, limits: limitUse(plan, usage), health,
    lastActivity: (last?.at as string | null) ?? null, support: grantView(grant),
  };
}

platform.get('/platform/overview', async (c) => {
  const orgs = await all('SELECT * FROM organisations ORDER BY created_at');
  const clients = await Promise.all(orgs.map(clientSummary));
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const daily = await all(
    `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM claims WHERE created_at > ? GROUP BY day ORDER BY day`, since,
  );
  const docsDaily = await all(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM documents WHERE created_at > ? GROUP BY day ORDER BY day`, since);
  const days: { day: string; files: number; documents: number }[] = [];
  for (let i = 29; i >= 0; i--) {
    const day = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
    days.push({ day, files: Number(daily.find((d) => d.day === day)?.n ?? 0), documents: Number(docsDaily.find((d) => d.day === day)?.n ?? 0) });
  }
  const sum = (pick: (u: (typeof clients)[number]['usage']) => number) => clients.reduce((total, client) => total + pick(client.usage), 0);
  const alerts = clients.flatMap((client) => client.health.reasons.map((reason) => ({ clientId: client.id, client: client.name, ...reason })))
    .sort((a, b) => (a.level === b.level ? 0 : a.level === 'critical' ? -1 : 1));
  return c.json({
    revenue: await revenue(),
    totals: {
      clients: clients.length, active: clients.filter((x) => x.status === 'active').length, suspended: clients.filter((x) => x.status === 'suspended').length,
      users: sum((u) => u.users), activeUsers: sum((u) => u.activeUsers), files: sum((u) => u.files), documents: sum((u) => u.documents),
      aiCalls: sum((u) => u.aiCalls), aiCost: Math.round(sum((u) => u.aiCost) * 100) / 100, storageBytes: sum((u) => u.storageBytes),
      vendors: await count('SELECT COUNT(*) AS n FROM vendor_accounts'),
      errors: await count('SELECT COUNT(*) AS n FROM platform_errors WHERE at > ?', new Date(Date.now() - 864e5).toISOString()),
    },
    health: { ok: clients.filter((x) => x.health.level === 'ok').length, attention: clients.filter((x) => x.health.level === 'attention').length, critical: clients.filter((x) => x.health.level === 'critical').length },
    alerts: alerts.slice(0, 30), days,
    top: [...clients].sort((a, b) => b.usage.documents - a.usage.documents).slice(0, 6).map((x) => ({ id: x.id, name: x.name, documents: x.usage.documents, files: x.usage.files, aiCost: x.usage.aiCost })),
  });
});

platform.get('/platform/clients', async (c) => {
  const orgs = await all('SELECT * FROM organisations ORDER BY name');
  return c.json(await Promise.all(orgs.map(clientSummary)));
});

platform.get('/platform/clients/:id', async (c) => {
  const org = await get('SELECT * FROM organisations WHERE id = ?', c.req.param('id'));
  if (!org) return c.json({ error: 'Client not found.' }, 404);
  const history = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - i);
    history.push(await usageFor(org.id, month(d)));
  }
  const [invoices, errors, owners, supportLog] = await Promise.all([
    all('SELECT * FROM invoices WHERE org_id = ? ORDER BY period DESC', org.id),
    all('SELECT at, route, message FROM platform_errors WHERE org_id = ? ORDER BY at DESC LIMIT 20', org.id),
    all("SELECT u.name, u.email, u.last_login_at FROM users u JOIN roles r ON r.id = u.role_id WHERE u.org_id = ? AND r.key = 'owner' AND u.active = 1", org.id),
    all("SELECT at, actor, action, detail FROM audit WHERE org_id = ? AND entity IN ('support','billing') ORDER BY at DESC LIMIT 30", org.id),
  ]);
  return c.json({
    ...(await clientSummary(org)), history, invoices: invoices.map(invoiceView), errors,
    owners: owners.map((o) => ({ name: o.name as string, email: o.email as string, lastLoginAt: o.last_login_at as string | null })), supportLog,
  });
});

platform.patch('/platform/clients/:id', async (c) => {
  const org = await get('SELECT * FROM organisations WHERE id = ?', c.req.param('id'));
  if (!org) return c.json({ error: 'Client not found.' }, 404);
  const body = z.object({
    planId: z.string().optional(), trialEndsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    billingEmail: z.union([z.literal(''), z.string().email('Enter a billing email address.')]).optional(), billingNote: z.string().max(500).optional(),
    status: z.enum(['active', 'suspended']).optional(),
  }).parse(await c.req.json());
  const changes: string[] = [];
  if (body.planId !== undefined) {
    if (!(await get('SELECT 1 AS x FROM plans WHERE id = ?', body.planId))) return c.json({ error: 'Choose a plan.' }, 400);
    await run('UPDATE organisations SET plan_id = ? WHERE id = ?', body.planId, org.id);
    changes.push(`plan ${body.planId}`);
  }
  if (body.trialEndsAt !== undefined) {
    await run('UPDATE organisations SET trial_ends_at = ? WHERE id = ?', body.trialEndsAt ? `${body.trialEndsAt}T23:59:59.000Z` : null, org.id);
    changes.push(body.trialEndsAt ? `trial to ${body.trialEndsAt}` : 'trial ended');
  }
  if (body.billingEmail !== undefined) await run('UPDATE organisations SET billing_email = ? WHERE id = ?', body.billingEmail, org.id);
  if (body.billingNote !== undefined) await run('UPDATE organisations SET billing_note = ? WHERE id = ?', body.billingNote, org.id);
  if (body.status) {
    if (org.id === c.get('user').org_id && body.status === 'suspended') return c.json({ error: 'You cannot suspend your own organisation.' }, 409);
    await run('UPDATE organisations SET status = ? WHERE id = ?', body.status, org.id);
    changes.push(body.status);
  }
  await audit(actorName(c), 'Changed a client', null, `${org.name}: ${changes.join(', ') || 'billing details'}`, 'platform');
  return c.json(await clientSummary((await get('SELECT * FROM organisations WHERE id = ?', org.id))!));
});

// ---- Invoices ----
platform.get('/platform/invoices', async (c) => {
  const rows = await all('SELECT i.*, o.name AS org_name FROM invoices i JOIN organisations o ON o.id = i.org_id ORDER BY i.issued_at DESC LIMIT 500');
  return c.json(rows.map(invoiceView));
});
platform.post('/platform/clients/:id/invoices', async (c) => {
  const org = await get('SELECT * FROM organisations WHERE id = ?', c.req.param('id'));
  if (!org) return c.json({ error: 'Client not found.' }, 404);
  const { period } = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/, 'Choose a month.') }).parse(await c.req.json());
  if (period > month()) return c.json({ error: 'That month has not started yet.' }, 400);
  const made = await makeInvoice(org, period, actorName(c));
  if (!made.invoice) return c.json({ error: 'Nothing to invoice: the client is internal, or was in their trial all month.' }, 409);
  return c.json(made.invoice, made.created ? 201 : 200);
});
for (const [path, status] of [['paid', 'paid'], ['void', 'void']] as const) {
  platform.post(`/platform/invoices/:id/${path}`, async (c) => {
    const invoice = await get('SELECT * FROM invoices WHERE id = ?', c.req.param('id'));
    if (!invoice) return c.json({ error: 'Invoice not found.' }, 404);
    if (invoice.status === 'paid' || invoice.status === 'void') return c.json({ error: `This invoice is already ${invoice.status}.` }, 409);
    await run('UPDATE invoices SET status = ?, paid_at = ? WHERE id = ?', status, status === 'paid' ? now() : null, invoice.id);
    await audit(actorName(c), status === 'paid' ? 'Marked an invoice paid' : 'Voided an invoice', null, invoice.number, 'platform');
    return c.json(invoiceView((await get('SELECT * FROM invoices WHERE id = ?', invoice.id))!));
  });
}

// ---- Plans and settings ----
platform.get('/platform/plans', async (c) => c.json({ plans: await plans(), currency: await currency() }));
const PlanInput = z.object({
  name: z.string().trim().min(2).max(60), price: z.number().min(0).max(1e7), trialDays: z.number().int().min(0).max(365), active: z.boolean().default(true),
  limits: z.object({ users: z.number().int().min(0).optional(), files: z.number().int().min(0).optional(), documents: z.number().int().min(0).optional(), storageGb: z.number().min(0).optional() }),
  overage: z.object({ file: z.number().min(0).optional(), document: z.number().min(0).optional() }),
});
const clean = <T extends Record<string, number | undefined>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as T;
platform.post('/platform/plans', async (c) => {
  const body = PlanInput.parse(await c.req.json());
  const id = `plan_${crypto.randomUUID().slice(0, 8)}`;
  const sort = (await count('SELECT COUNT(*) AS n FROM plans')) + 1;
  await run('INSERT INTO plans (id, name, price, limits_json, overage_json, trial_days, sort, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, body.name, body.price, JSON.stringify(clean(body.limits)), JSON.stringify(clean(body.overage)), body.trialDays, sort, body.active ? 1 : 0, now());
  await audit(actorName(c), 'Created a plan', null, body.name, 'platform');
  return c.json(planView((await get('SELECT * FROM plans WHERE id = ?', id))!), 201);
});
platform.put('/platform/plans/:id', async (c) => {
  const row = await get('SELECT * FROM plans WHERE id = ?', c.req.param('id'));
  if (!row) return c.json({ error: 'Plan not found.' }, 404);
  if (row.internal) return c.json({ error: 'The internal plan cannot be changed.' }, 409);
  const body = PlanInput.parse(await c.req.json());
  await run('UPDATE plans SET name = ?, price = ?, limits_json = ?, overage_json = ?, trial_days = ?, active = ? WHERE id = ?',
    body.name, body.price, JSON.stringify(clean(body.limits)), JSON.stringify(clean(body.overage)), body.trialDays, body.active ? 1 : 0, row.id);
  await audit(actorName(c), 'Changed a plan', null, body.name, 'platform');
  return c.json(planView((await get('SELECT * FROM plans WHERE id = ?', row.id))!));
});
platform.get('/platform/settings', async (c) => c.json({
  currency: await currency(), aiInputPerMillion: Number(await platformSetting('ai_input_per_million', '3')), aiOutputPerMillion: Number(await platformSetting('ai_output_per_million', '15')),
}));
platform.put('/platform/settings', async (c) => {
  const body = z.object({ currency: z.string().trim().min(1).max(6), aiInputPerMillion: z.number().min(0).max(1000), aiOutputPerMillion: z.number().min(0).max(1000) }).parse(await c.req.json());
  await setPlatformSetting('currency', body.currency);
  await setPlatformSetting('ai_input_per_million', String(body.aiInputPerMillion));
  await setPlatformSetting('ai_output_per_million', String(body.aiOutputPerMillion));
  await audit(actorName(c), 'Changed platform settings', null, `${body.currency}, AI ${body.aiInputPerMillion}/${body.aiOutputPerMillion} per million tokens`, 'platform');
  return c.json(body);
});

// ---- Errors and vendors ----
platform.get('/platform/errors', async (c) => c.json(
  (await all('SELECT e.*, o.name AS org_name FROM platform_errors e LEFT JOIN organisations o ON o.id = e.org_id ORDER BY e.at DESC LIMIT 200'))
    .map((row) => ({ at: row.at as string, route: row.route as string, message: row.message as string, client: (row.org_name as string) ?? null })),
));
platform.get('/platform/vendors', async (c) => {
  const rows = await all(
    `SELECT a.id, a.name, a.email, a.last_login_at, a.created_at, COUNT(DISTINCT v.org_id) AS clients,
       (SELECT COUNT(*) FROM jobs j JOIN vendors v2 ON v2.id = j.vendor_id WHERE v2.account_id = a.id) AS jobs,
       (SELECT COUNT(*) FROM jobs j JOIN vendors v2 ON v2.id = j.vendor_id WHERE v2.account_id = a.id AND j.status IN ('sent','accepted','in_progress')) AS open_jobs,
       (SELECT AVG(j.rating) FROM jobs j JOIN vendors v2 ON v2.id = j.vendor_id WHERE v2.account_id = a.id AND j.rating IS NOT NULL) AS rating
     FROM vendor_accounts a LEFT JOIN vendors v ON v.account_id = a.id GROUP BY a.id ORDER BY jobs DESC, a.name`,
  );
  return c.json(rows.map((row) => ({
    id: row.id as string, name: row.name as string, email: row.email as string, clients: Number(row.clients), jobs: Number(row.jobs), openJobs: Number(row.open_jobs),
    rating: row.rating == null ? null : Math.round(Number(row.rating) * 10) / 10, lastLoginAt: row.last_login_at as string | null, joined: Boolean(row.last_login_at),
  })));
});

// ---- Support: entering a client's account with their permission ----
platform.post('/platform/clients/:id/support/enter', async (c) => {
  const org = await get('SELECT * FROM organisations WHERE id = ?', c.req.param('id'));
  if (!org) return c.json({ error: 'Client not found.' }, 404);
  const user = c.get('user');
  const grant = await enterSupport(user.session_id, org.id, user);
  if (!grant) return c.json({ error: `${org.name} has not let support in. Their Owner can, under Settings, Support access.` }, 403);
  return c.json(grant);
});

/** Routes for every signed-in person: their own organisation's plan, usage and invoices, and support access. */
export const billing = new Hono<Env>();
billing.post('/support/leave', async (c) => {
  const user = c.get('user');
  if (!user.support) return c.json({ ok: true });
  await leaveSupport(user.session_id, user.org_id, user);
  return c.json({ ok: true });
});
const ownerOnly = (c: { get: (k: 'access') => { isOwner: boolean } }) => c.get('access').isOwner;
billing.get('/billing', async (c) => {
  const access = c.get('access');
  if (!access.isOwner && !access.permissions.has('settings.manage')) return c.json({ error: 'Only an Owner or someone who manages settings can see billing.' }, 403);
  const org = (await get('SELECT * FROM organisations WHERE id = ?', access.orgId))!;
  const plan = await planFor(org);
  const usage = await usageFor(org.id);
  return c.json({
    plan, usage, limits: limitUse(plan, usage), trialEndsAt: org.trial_ends_at as string | null, billingEmail: org.billing_email as string, currency: await currency(),
    invoices: (await all('SELECT * FROM invoices WHERE org_id = ? ORDER BY period DESC', org.id)).map(invoiceView),
    plans: (await plans()).filter((p) => p.active && !p.internal),
    support: grantView(await activeGrant(org.id)), supportHours: SUPPORT_HOURS, isOwner: access.isOwner,
  });
});
billing.put('/billing/email', async (c) => {
  if (!ownerOnly(c)) return c.json({ error: 'Only an Owner can change this.' }, 403);
  const { email } = z.object({ email: z.union([z.literal(''), z.string().email('Enter an email address.')]) }).parse(await c.req.json());
  await run('UPDATE organisations SET billing_email = ? WHERE id = ?', email, c.get('access').orgId);
  await audit(actorName(c), 'Changed the billing email', null, email, 'billing');
  return c.json({ ok: true });
});
billing.post('/billing/plan-request', async (c) => {
  if (!ownerOnly(c)) return c.json({ error: 'Only an Owner can ask for a different plan.' }, 403);
  const { planId, note } = z.object({ planId: z.string(), note: z.string().max(1000).default('') }).parse(await c.req.json());
  const plan = await get('SELECT * FROM plans WHERE id = ? AND active = 1 AND internal = 0', planId);
  if (!plan) return c.json({ error: 'Choose a plan.' }, 400);
  const org = (await get('SELECT * FROM organisations WHERE id = ?', c.get('access').orgId))!;
  await audit(actorName(c), 'Asked for a different plan', null, `${plan.name}${note ? `: ${note}` : ''}`, 'billing');
  // The platform's own admins hear about it.
  const admins = (await all('SELECT id, org_id FROM users WHERE platform_admin = 1 AND active = 1'));
  const { withOrg } = await import('../db.ts');
  for (const admin of admins) {
    await withOrg(admin.org_id, () => notify([admin.id], { kind: 'request', title: `${org.name} asks to move to ${plan.name}`, body: `${actorName(c)}${note ? `: ${note}` : ''}` }));
  }
  return c.json({ ok: true });
});
billing.post('/support/grant', async (c) => {
  if (!ownerOnly(c)) return c.json({ error: 'Only an Owner can let support in.' }, 403);
  if (c.get('user').support) return c.json({ error: 'Support cannot let itself in.' }, 403);
  const body = z.object({ level: z.enum(['view', 'full']), hours: z.number().refine((h) => (SUPPORT_HOURS as readonly number[]).includes(h), 'Choose how long.'), reason: z.string().max(500).default('') }).parse(await c.req.json());
  return c.json(await grantSupport(c.get('access').orgId, body.level, body.hours, body.reason, c.get('user')), 201);
});
billing.delete('/support/grant', async (c) => {
  if (!ownerOnly(c)) return c.json({ error: 'Only an Owner can end support access.' }, 403);
  await revokeSupport(c.get('access').orgId, actorName(c));
  return c.json({ ok: true });
});
