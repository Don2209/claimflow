import { Hono } from 'hono';
import { z } from 'zod';
import { maskRow, scopeWhere } from '../access.ts';
import { allocationRules, assign, chooseFor, saveAllocationRules, workload, type AllocationRules } from '../allocation.ts';
import { claimRows, currentIndustry, requestView } from '../claims.ts';
import { all, audit, get, now, orgId, run } from '../db.ts';
import { actorName, requirePermission, visibleClaim, type Env } from '../http.ts';
import { inboundList, inboundView, resolveInbound, TriageProblem } from '../intake.ts';
import { syncClaim } from '../lifecycle.ts';
import { requestSettings, RequestProblem, saveRequestSettings, sendRequest } from '../requests.ts';

export const work = new Hono<Env>();

// ---- Intake: email the rules could not sort ----
work.get('/inbound', requirePermission('intake.triage'), async (c) => {
  const status = c.req.query('status') === 'done' ? 'done' : 'waiting';
  const limit = Math.min(Number(c.req.query('limit')) || 50, 200);
  const rows = await inboundList(status, limit + 1, c.req.query('before'));
  if (rows.length > limit) c.header('X-Next-Cursor', String(rows[limit - 1].created_at));
  return c.json(rows.slice(0, limit).map(inboundView));
});

work.post('/inbound/:id/resolve', requirePermission('intake.triage'), async (c) => {
  const body = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('attach'), claimId: z.string() }),
    z.object({ kind: z.literal('new') }),
    z.object({ kind: z.literal('ignore') }),
  ]).parse(await c.req.json());
  if (body.kind === 'attach' && !(await visibleClaim(c, body.claimId))) return c.json({ error: 'File not found.' }, 404);
  try {
    const claim = await resolveInbound(c.req.param('id')!, body, actorName(c));
    return c.json({ ok: true, claimId: claim?.id ?? null, ref: claim?.ref ?? null });
  } catch (error) {
    if (error instanceof TriageProblem) return c.json({ error: error.message }, 409);
    throw error;
  }
});

// ---- Validation: files held until their required documents arrive ----
work.get('/validation', requirePermission('files.view'), async (c) => {
  const access = c.get('access');
  const where = scopeWhere(access);
  const rows = await all(
    `SELECT c.* FROM claims c WHERE ${where.sql} AND c.industry = ? AND c.status IN ('validating','intake') ORDER BY c.created_at LIMIT 300`,
    ...where.args, (await currentIndustry()).id,
  );
  const requests = rows.length
    ? await all(`SELECT * FROM document_requests WHERE claim_id IN (${rows.map(() => '?').join(',')}) ORDER BY created_at DESC`, ...rows.map((row) => row.id))
    : [];
  const latest = new Map<string, ReturnType<typeof requestView>>();
  for (const request of requests) if (!latest.has(request.claim_id)) latest.set(request.claim_id, requestView(request));
  return c.json((await claimRows(rows)).map((row) => ({ ...maskRow(access, row), request: latest.get(row.id) ?? null })));
});

// ---- Requests for missing documents ----
work.get('/requests', requirePermission('requests.send', 'requests.approve'), async (c) => {
  const access = c.get('access');
  const where = scopeWhere(access);
  const status = c.req.query('status');
  const filter = status === 'draft' ? "r.status IN ('draft','approved')" : status === 'sent' ? "r.status = 'sent'" : status === 'closed' ? "r.status IN ('fulfilled','cancelled')" : '1';
  const rows = await all(
    `SELECT r.*, c.ref, c.claimant_name FROM document_requests r JOIN claims c ON c.id = r.claim_id WHERE ${where.sql} AND ${filter} ORDER BY r.updated_at DESC LIMIT 300`,
    ...where.args,
  );
  return c.json(rows.map((row) => ({ ...requestView(row), ref: row.ref as string, claimantName: row.claimant_name as string, to: access.hidden.has('contact') ? 'Hidden' : (row.recipient as string) })));
});

const visibleRequest = async (c: Parameters<typeof visibleClaim>[0], id: string) => {
  const where = scopeWhere(c.get('access'));
  return get(`SELECT r.* FROM document_requests r JOIN claims c ON c.id = r.claim_id WHERE r.id = ? AND ${where.sql}`, id, ...where.args);
};

work.put('/requests/:id', requirePermission('requests.send'), async (c) => {
  const request = await visibleRequest(c, c.req.param('id')!);
  if (!request) return c.json({ error: 'Request not found.' }, 404);
  if (!['draft', 'approved'].includes(request.status)) return c.json({ error: 'This request has already gone.' }, 409);
  const body = z.object({ to: z.string().email('Enter a valid email address.'), subject: z.string().min(1).max(300), body: z.string().min(1).max(10000) }).parse(await c.req.json());
  await run('UPDATE document_requests SET recipient = ?, subject = ?, body = ?, edited = 1, updated_at = ? WHERE id = ?', body.to, body.subject, body.body, now(), request.id);
  await audit(actorName(c), 'Edited a request for missing documents', (await get('SELECT ref FROM claims WHERE id = ?', request.claim_id))?.ref ?? null, '', 'request');
  return c.json(requestView((await get('SELECT * FROM document_requests WHERE id = ?', request.id))!));
});

/** Approving sends it, so a request someone has checked never waits for a second press. */
work.post('/requests/:id/send', requirePermission('requests.approve', 'requests.send'), async (c) => {
  const request = await visibleRequest(c, c.req.param('id')!);
  if (!request) return c.json({ error: 'Request not found.' }, 404);
  const { viaOwnEmail } = z.object({ viaOwnEmail: z.boolean().default(false) }).parse(await c.req.json().catch(() => ({})));
  // A request ClaimsFlow drafted on its own needs someone allowed to approve; one a person wrote can be sent by them.
  if (request.created_by === 'ClaimsFlow' && !request.edited && !c.get('access').permissions.has('requests.approve')) {
    return c.json({ error: 'A request drafted automatically needs someone who can approve requests.' }, 403);
  }
  try {
    await sendRequest(request.id, actorName(c), viaOwnEmail ? 'own' : 'email');
  } catch (error) {
    if (error instanceof RequestProblem) return c.json({ error: error.message }, 409);
    console.error(error);
    return c.json({ error: 'The email could not be sent. Check the mail settings, or send it from your own email.' }, 502);
  }
  return c.json(requestView((await get('SELECT * FROM document_requests WHERE id = ?', request.id))!));
});

work.post('/requests/:id/cancel', requirePermission('requests.approve', 'requests.send'), async (c) => {
  const request = await visibleRequest(c, c.req.param('id')!);
  if (!request) return c.json({ error: 'Request not found.' }, 404);
  await run("UPDATE document_requests SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('draft','approved','sent')", now(), request.id);
  await audit(actorName(c), 'Withdrew a request for missing documents', (await get('SELECT ref FROM claims WHERE id = ?', request.claim_id))?.ref ?? null, '', 'request');
  return c.json({ ok: true });
});

work.get('/settings/requests', requirePermission('settings.manage', 'requests.approve'), async (c) => c.json(await requestSettings()));
work.put('/settings/requests', requirePermission('settings.manage'), async (c) => {
  const next = z.object({ approval: z.boolean(), remindAfterDays: z.number().int().min(0).max(60), maxReminders: z.number().int().min(0).max(10) }).parse(await c.req.json());
  await saveRequestSettings(next);
  await audit(actorName(c), 'Changed request settings', null, `${next.approval ? 'Approval needed' : 'Sent automatically'}, remind after ${next.remindAfterDays} days, up to ${next.maxReminders} times`, 'settings');
  return c.json(next);
});

// ---- Allocation ----
work.get('/allocation', requirePermission('allocation.view'), async (c) => {
  const industry = await currentIndustry();
  const [people, waiting, rules, teams] = await Promise.all([
    workload(),
    all("SELECT * FROM claims WHERE org_id = ? AND industry = ? AND assigned_to IS NULL AND status IN ('ready','validating','intake') ORDER BY CASE status WHEN 'ready' THEN 0 ELSE 1 END, created_at LIMIT 200", orgId(), industry.id),
    allocationRules(),
    all('SELECT id, name FROM teams WHERE org_id = ?', orgId()),
  ]);
  const open = await all(
    "SELECT assigned_to, complexity, COUNT(*) AS n FROM claims WHERE org_id = ? AND status IN ('allocated','in_progress') GROUP BY assigned_to, complexity",
    orgId(),
  );
  return c.json({
    rules,
    // The Owner is never chosen by the rules, so they appear only while they hold files given to them by hand.
    people: people.filter((person) => person.roleKey !== 'owner' || person.open > 0).map((person) => ({
      id: person.id, name: person.name, title: person.title, role: person.role_name, teamId: person.team_id, available: Boolean(person.available),
      capacity: Number(person.capacity), skills: person.skills, open: person.open, load: person.load,
      byComplexity: Object.fromEntries(open.filter((row) => row.assigned_to === person.id).map((row) => [row.complexity, Number(row.n)])),
    })),
    waiting: (await claimRows(waiting)).map((row) => maskRow(c.get('access'), row)),
    teams,
  });
});

work.post('/claims/:id/assign', requirePermission('allocation.assign'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({ userId: z.string().nullable(), reason: z.string().max(300).default(''), override: z.boolean().default(false), auto: z.boolean().default(false) }).parse(await c.req.json());
  const rules = await allocationRules();
  let userId = body.userId;
  let reason = body.reason;
  if (body.auto) {
    const choice = await chooseFor(claim, rules);
    if (!choice.person) return c.json({ error: choice.reason }, 409);
    userId = choice.person.id;
    reason = choice.reason;
  }
  if (userId && rules.requireComplete && ['intake', 'validating'].includes(claim.status) && !body.override) {
    return c.json({ error: 'This file is still waiting on documents. Allocate it anyway only with a reason.', needsOverride: true }, 409);
  }
  if (userId && body.override && !reason.trim()) return c.json({ error: 'Say why it is being allocated before it is complete.' }, 400);
  const ok = await assign(claim.id, userId, reason || (userId ? 'Allocated by hand' : ''), actorName(c));
  if (!ok) return c.json({ error: 'That person cannot take files.' }, 400);
  return c.json({ ok: true });
});

const Rules = z.object({
  enabled: z.boolean(), strategy: z.enum(['least_loaded', 'round_robin']), maxOpen: z.number().int().min(0).max(1000), useSkills: z.boolean(),
  highComplexityRoles: z.array(z.string()).max(50), teamByClass: z.record(z.string(), z.string()), valueMedium: z.number().min(0), valueHigh: z.number().min(0),
  hardClasses: z.array(z.string()).max(100), requireComplete: z.boolean(),
}) satisfies z.ZodType<AllocationRules>;

work.put('/allocation/rules', requirePermission('allocation.rules'), async (c) => {
  const rules = Rules.parse(await c.req.json());
  if (rules.valueHigh && rules.valueHigh < rules.valueMedium) return c.json({ error: 'The value for hard files must be at least the value for medium ones.' }, 400);
  await saveAllocationRules(rules);
  await audit(actorName(c), 'Changed allocation rules', null, `${rules.enabled ? 'Automatic' : 'By hand'}, ${rules.strategy.replace('_', ' ')}${rules.maxOpen ? `, at most ${rules.maxOpen} open each` : ''}`, 'settings');
  // Files already in the system may be easier or harder under the new thresholds.
  for (const row of await all("SELECT id FROM claims WHERE org_id = ? AND status <> 'handed_over' LIMIT 1000", orgId())) await syncClaim(row.id);
  return c.json(rules);
});
