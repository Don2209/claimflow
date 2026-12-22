import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { can, scopeWhere } from '../access.ts';
import { clientKey, commercialSettings, comparables, packFor, relationship, saveCommercialSettings, type OfferBody } from '../commercial.ts';
import { all, audit, get, now, orgId, run, type Row } from '../db.ts';
import { actorName, NOT_ALLOWED, requirePermission, visibleClaim, type Env } from '../http.ts';
import { industryOf } from '../industries.ts';
import { answerOffer, offerHistory, OfferProblem, saveDraft, sendOffer, settleOffer, submitOffer, withdrawOffer, workFor } from '../offers.ts';

/** The commercial desk: offers and their negotiation, bills, client volume terms, walls, conflict checks and pricing insight. */
export const commercial = new Hono<Env>();

const orgIndustry = async () => ((await get('SELECT industry FROM organisations WHERE id = ?', orgId()))?.industry as string) || 'insurance';
const noMoney = (c: Context<Env>) => c.get('access').hidden.has('money');
const problem = (c: Context<Env>, error: unknown) => {
  if (error instanceof OfferProblem) return c.json({ error: error.message }, 409);
  throw error;
};

const Num = z.number().finite().min(0).max(1e12);
const Body = z.object({
  phases: z.array(z.object({ name: z.string().max(120), hours: z.record(z.string().max(40), z.number().finite().min(0).max(100000)) })).max(30).optional(),
  lines: z.array(z.object({ label: z.string().max(160), amount: Num, kind: z.enum(['charge', 'deduction', 'info']) })).max(40).optional(),
  terms: z.record(z.string().max(40), z.union([z.number().finite(), z.string().max(200)])).optional(),
  included: z.array(z.string().max(300)).max(30).optional(),
  excluded: z.array(z.string().max(300)).max(30).optional(),
  assumptions: z.array(z.string().max(300)).max(30).optional(),
  message: z.string().max(3000).optional(),
}) satisfies z.ZodType<OfferBody>;

// ---- What this organisation's desk looks like ----
commercial.get('/commercial/pack', async (c) => {
  const industry = await orgIndustry();
  const settings = await commercialSettings(industry);
  return c.json({ pack: packFor(industry), settings });
});

// ---- One file ----
commercial.get('/claims/:id/commercial', async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  if (noMoney(c)) return c.json({ hidden: true });
  const access = c.get('access');
  const industry = industryOf(claim);
  const pack = packFor(industry);
  const className = claim.class_id ? ((await get('SELECT name FROM classes WHERE id = ?', claim.class_id))?.name as string) : '';
  const settings = await commercialSettings(industry.id);
  return c.json({
    pack, settings, className,
    template: pack.phases ? (pack.phases[className] ?? pack.phases['']) : null,
    offers: await offerHistory(claim.id),
    comparables: pack.tools.includes('comparables') ? await comparables(claim) : null,
    relationship: pack.tools.includes('tiers') ? await relationship(claim.claimant_name) : null,
    bills: pack.tools.includes('bills') ? (await all('SELECT * FROM bills WHERE claim_id = ? ORDER BY billed_at DESC', claim.id)).map(billView) : null,
    conflict: pack.tools.includes('conflicts') ? await latestConflict(claim.id) : null,
    suggestedNames: [claim.claimant_name, claim.vehicle_reg].filter((name: string) => name && name.trim().length > 1),
    me: {
      canMake: can(access, 'offers.make'), canApprove: can(access, 'offers.approve'), canCheck: can(access, 'conflicts.check'),
      userId: access.user.id, limit: access.approvalLimit,
    },
  });
});

commercial.post('/claims/:id/offers/preview', requirePermission('offers.make'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  return c.json(await workFor(claim, Body.parse(await c.req.json()), c.get('access')));
});

commercial.put('/claims/:id/offers/draft', requirePermission('offers.make'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  try {
    return c.json(await saveDraft(claim, c.get('access'), Body.parse(await c.req.json()), actorName(c)));
  } catch (error) {
    return problem(c, error);
  }
});

for (const action of ['submit', 'send', 'withdraw'] as const) {
  commercial.post(`/claims/:id/offers/${action}`, requirePermission('offers.make'), async (c) => {
    const claim = await visibleClaim(c, c.req.param('id'));
    if (!claim) return c.json({ error: 'File not found.' }, 404);
    try {
      if (action === 'submit') return c.json(await submitOffer(claim, c.get('access'), actorName(c)));
      if (action === 'send') return c.json(await sendOffer(claim, actorName(c)));
      await withdrawOffer(claim, actorName(c));
      return c.json({ ok: true });
    } catch (error) {
      return problem(c, error);
    }
  });
}

for (const [path, approve] of [['approve', true], ['reject', false]] as const) {
  commercial.post(`/claims/:id/offers/:offerId/${path}`, requirePermission('offers.approve'), async (c) => {
    const claim = await visibleClaim(c, c.req.param('id'));
    if (!claim) return c.json({ error: 'File not found.' }, 404);
    const { note } = z.object({ note: z.string().max(2000).default('') }).parse(await c.req.json().catch(() => ({})));
    if (!approve && !note.trim()) return c.json({ error: 'Say why, so they know what to change.' }, 400);
    try {
      return c.json(await settleOffer(claim, c.req.param('offerId')!, c.get('access'), approve, note, actorName(c)));
    } catch (error) {
      return problem(c, error);
    }
  });
}

/** An answer given by phone or in a meeting, recorded by staff. */
commercial.post('/claims/:id/offers/answer', requirePermission('offers.make'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({ response: z.enum(['accepted', 'declined', 'countered']), amount: Num.optional(), note: z.string().max(2000).default('') }).parse(await c.req.json());
  try {
    return c.json(await answerOffer(claim, body, actorName(c)));
  } catch (error) {
    return problem(c, error);
  }
});

// ---- Bills, for realisation and volume tiers ----
const billView = (row: Row) => ({ id: row.id as string, amount: Number(row.amount), writtenOff: Number(row.written_off), note: row.note as string, billedAt: row.billed_at as string, by: row.created_by as string });
commercial.post('/claims/:id/bills', requirePermission('offers.make'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({ amount: Num, writtenOff: Num.default(0), note: z.string().max(500).default(''), billedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(await c.req.json());
  if (!body.amount) return c.json({ error: 'Enter the amount billed.' }, 400);
  if (body.writtenOff > body.amount) return c.json({ error: 'The amount written off cannot be more than the bill.' }, 400);
  const id = crypto.randomUUID();
  await run('INSERT INTO bills (id, org_id, claim_id, amount, written_off, note, billed_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), claim.id, body.amount, body.writtenOff, body.note, body.billedAt ? `${body.billedAt}T12:00:00.000Z` : now(), actorName(c));
  await audit(actorName(c), 'Recorded a bill', claim.ref, `${body.amount.toLocaleString('en')}${body.writtenOff ? `, ${body.writtenOff.toLocaleString('en')} written off` : ''}`, 'file');
  return c.json(billView((await get('SELECT * FROM bills WHERE id = ?', id))!), 201);
});
commercial.delete('/bills/:id', requirePermission('offers.make'), async (c) => {
  const bill = await get('SELECT * FROM bills WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  const claim = bill ? await visibleClaim(c, bill.claim_id) : undefined;
  if (!bill || !claim) return c.json({ error: 'Bill not found.' }, 404);
  await run('DELETE FROM bills WHERE id = ?', bill.id);
  await audit(actorName(c), 'Removed a bill', claim.ref, Number(bill.amount).toLocaleString('en'), 'file');
  return c.json({ ok: true });
});

// ---- Settings: rate card and guardrails ----
commercial.get('/commercial/settings', requirePermission('pricing.manage'), async (c) => c.json(await commercialSettings(await orgIndustry())));
commercial.put('/commercial/settings', requirePermission('pricing.manage'), async (c) => {
  const body = z.object({
    currency: z.string().max(6).default(''),
    rateCard: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]{1,40}$/), label: z.string().min(1).max(60), rate: Num, cost: Num })).max(12),
    marginFloor: z.number().min(0).max(100), minRate: z.number().min(0).max(100), maxRentDiscount: z.number().min(0).max(100),
    minAgencyFee: Num, maxIncomeShare: z.number().min(1).max(100), validDays: z.number().int().min(1).max(365),
  }).parse(await c.req.json());
  if (new Set(body.rateCard.map((role) => role.key)).size !== body.rateCard.length) return c.json({ error: 'Each role on the rate card needs its own name.' }, 400);
  await saveCommercialSettings(body);
  await audit(actorName(c), 'Changed the rate card and guardrails', null, `Margin floor ${body.marginFloor}%`, 'settings');
  return c.json(body);
});

// ---- Clients: volume terms ----
commercial.get('/commercial/clients', async (c) => {
  if (noMoney(c)) return c.json({ error: NOT_ALLOWED }, 403);
  const rows = await all('SELECT * FROM client_terms WHERE org_id = ? ORDER BY name', orgId());
  const out = [];
  for (const row of rows) out.push({ ...(await relationship(row.name as string))!, note: row.note as string });
  return c.json(out);
});
commercial.put('/commercial/clients', requirePermission('pricing.manage'), async (c) => {
  const body = z.object({
    name: z.string().trim().min(2).max(200),
    tiers: z.array(z.object({ from: Num, pct: z.number().min(0).max(100) })).max(10),
    note: z.string().max(500).default(''),
  }).parse(await c.req.json());
  const key = clientKey(body.name);
  const tiers = [...body.tiers].sort((a, b) => a.from - b.from);
  await run(
    `INSERT INTO client_terms (id, org_id, client_key, name, tiers_json, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (org_id, client_key) DO UPDATE SET name = excluded.name, tiers_json = excluded.tiers_json, note = excluded.note`,
    crypto.randomUUID(), orgId(), key, body.name, JSON.stringify(tiers), body.note, now(),
  );
  await audit(actorName(c), 'Set volume terms for a client', null, `${body.name}: ${tiers.map((tier) => `${tier.pct}% from ${tier.from.toLocaleString('en')}`).join(', ') || 'no tiers'}`, 'settings');
  return c.json(await relationship(body.name));
});
commercial.delete('/commercial/clients/:id', requirePermission('pricing.manage'), async (c) => {
  const row = await get('SELECT * FROM client_terms WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Client not found.' }, 404);
  await run('DELETE FROM client_terms WHERE id = ?', row.id);
  await audit(actorName(c), 'Removed volume terms for a client', null, row.name, 'settings');
  return c.json({ ok: true });
});

// ---- Walls ----
const wallView = async (row: Row) => {
  const members = JSON.parse(row.members_json) as string[];
  const people = members.length ? await all(`SELECT id, name FROM users WHERE id IN (${members.map(() => '?').join(',')})`, ...members) : [];
  const files = Number((await get('SELECT COUNT(*) AS n FROM claims WHERE org_id = ? AND lower(trim(claimant_name)) = ?', orgId(), row.client_key))?.n ?? 0);
  return { id: row.id as string, name: row.name as string, clientName: row.client_name as string, reason: row.reason as string, members: people.map((p) => ({ id: p.id as string, name: p.name as string })), files, createdBy: row.created_by as string, createdAt: row.created_at as string };
};
const WallInput = z.object({ clientName: z.string().trim().min(2).max(200), name: z.string().trim().max(120).default(''), reason: z.string().max(1000).default(''), members: z.array(z.string()).max(500) });
async function cleanMembers(ids: string[]) {
  if (!ids.length) return [];
  const rows = await all(`SELECT id FROM users WHERE org_id = ? AND id IN (${ids.map(() => '?').join(',')})`, orgId(), ...ids);
  return rows.map((row) => row.id as string);
}
commercial.get('/walls/people', requirePermission('walls.manage'), async (c) =>
  c.json((await all('SELECT id, name, title FROM users WHERE org_id = ? AND active = 1 ORDER BY name', orgId())).map((row) => ({ id: row.id as string, name: row.name as string, title: (row.title as string) || '' }))));
commercial.get('/walls', requirePermission('walls.manage'), async (c) => {
  const rows = await all('SELECT * FROM walls WHERE org_id = ? ORDER BY client_name', orgId());
  return c.json(await Promise.all(rows.map(wallView)));
});
commercial.post('/walls', requirePermission('walls.manage'), async (c) => {
  const body = WallInput.parse(await c.req.json());
  const key = clientKey(body.clientName);
  if (await get('SELECT 1 AS x FROM walls WHERE org_id = ? AND client_key = ?', orgId(), key)) return c.json({ error: 'This client already has a wall. Change that one.' }, 409);
  const members = await cleanMembers(body.members);
  if (!members.length) return c.json({ error: 'Name at least one person inside the wall.' }, 400);
  const id = crypto.randomUUID();
  await run('INSERT INTO walls (id, org_id, name, client_key, client_name, members_json, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), body.name || body.clientName, key, body.clientName, JSON.stringify(members), body.reason, actorName(c), now());
  await audit(actorName(c), 'Put up a wall', null, `${body.clientName}: ${members.length} inside${body.reason ? `. ${body.reason}` : ''}`, 'settings');
  return c.json(await wallView((await get('SELECT * FROM walls WHERE id = ?', id))!), 201);
});
commercial.put('/walls/:id', requirePermission('walls.manage'), async (c) => {
  const row = await get('SELECT * FROM walls WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Wall not found.' }, 404);
  const body = WallInput.parse(await c.req.json());
  const members = await cleanMembers(body.members);
  if (!members.length) return c.json({ error: 'Name at least one person inside the wall.' }, 400);
  const before = new Set(JSON.parse(row.members_json) as string[]);
  const added = members.filter((id) => !before.has(id)).length;
  const removed = [...before].filter((id) => !members.includes(id)).length;
  await run('UPDATE walls SET name = ?, reason = ?, members_json = ? WHERE id = ?', body.name || row.client_name, body.reason, JSON.stringify(members), row.id);
  await audit(actorName(c), 'Changed a wall', null, `${row.client_name}: ${added} added, ${removed} removed`, 'settings');
  return c.json(await wallView((await get('SELECT * FROM walls WHERE id = ?', row.id))!));
});
commercial.delete('/walls/:id', requirePermission('walls.manage'), async (c) => {
  const row = await get('SELECT * FROM walls WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Wall not found.' }, 404);
  await run('DELETE FROM walls WHERE id = ?', row.id);
  await audit(actorName(c), 'Took down a wall', null, row.client_name, 'settings');
  return c.json({ ok: true });
});

// ---- Conflict checks ----
/**
 * Searches every file in the organisation, whatever the person's own view, because a conflict hides exactly where
 * they cannot look. It returns only the reference, where the name appears and the status: never the file itself.
 */
async function searchConflicts(names: string[], exceptClaimId: string | null) {
  const out = [];
  for (const raw of names) {
    const name = raw.trim();
    if (name.length < 3) continue;
    const like = `%${name.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = await all(
      `SELECT c.id, c.ref, c.status, c.created_at, c.handed_over_at,
         CASE WHEN c.claimant_name LIKE ? ESCAPE '\\' THEN 'client' WHEN c.vehicle_reg LIKE ? ESCAPE '\\' THEN 'other' ELSE 'mentioned' END AS role,
         EXISTS (SELECT 1 FROM walls w WHERE w.org_id = c.org_id AND w.client_key = lower(trim(c.claimant_name))) AS walled
       FROM claims c WHERE c.org_id = ? AND c.id IS NOT ? AND (c.claimant_name LIKE ? ESCAPE '\\' OR c.vehicle_reg LIKE ? ESCAPE '\\'
         OR EXISTS (SELECT 1 FROM documents d WHERE d.claim_id = c.id AND d.fields_json LIKE ? ESCAPE '\\'))
       ORDER BY c.created_at DESC LIMIT 20`,
      like, like, orgId(), exceptClaimId, like, like, like,
    );
    out.push({
      name,
      hits: rows.map((row) => ({ ref: row.ref as string, role: row.role as 'client' | 'other' | 'mentioned', status: row.handed_over_at ? 'closed' : (row.status as string), opened: row.created_at as string, walled: Boolean(row.walled) })),
    });
  }
  return out;
}
const conflictView = (row: Row) => ({
  id: row.id as string, names: JSON.parse(row.names_json) as string[], hits: JSON.parse(row.hits_json), outcome: row.outcome as 'clear' | 'conflict' | 'waived',
  note: row.note as string, by: row.checked_by as string, at: row.checked_at as string,
});
const latestConflict = async (claimId: string) => {
  const row = await get('SELECT * FROM conflict_checks WHERE claim_id = ? ORDER BY checked_at DESC LIMIT 1', claimId);
  return row ? conflictView(row) : null;
};
const Names = z.array(z.string().max(200)).min(1).max(12);
commercial.post('/conflicts/search', requirePermission('conflicts.check'), async (c) => {
  const { names, claimId } = z.object({ names: Names, claimId: z.string().optional() }).parse(await c.req.json());
  const results = await searchConflicts(names, claimId ?? null);
  await audit(actorName(c), 'Ran a conflict search', null, names.join(', '), 'search');
  return c.json(results);
});
commercial.post('/claims/:id/conflicts', requirePermission('conflicts.check'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({ names: Names, outcome: z.enum(['clear', 'conflict', 'waived']), note: z.string().max(2000).default('') }).parse(await c.req.json());
  if (body.outcome !== 'clear' && !body.note.trim()) return c.json({ error: body.outcome === 'waived' ? 'Say who waived it and on what basis.' : 'Describe the conflict.' }, 400);
  const hits = await searchConflicts(body.names, claim.id);
  const id = crypto.randomUUID();
  await run('INSERT INTO conflict_checks (id, org_id, claim_id, names_json, hits_json, outcome, note, checked_by, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), claim.id, JSON.stringify(body.names), JSON.stringify(hits), body.outcome, body.note, actorName(c), now());
  const label = { clear: 'Cleared the conflict check', conflict: 'Recorded a conflict', waived: 'Recorded a waived conflict' }[body.outcome];
  await audit(actorName(c), label, claim.ref, `${body.names.join(', ')}${body.note ? `: ${body.note}` : ''}`, 'file');
  return c.json(conflictView((await get('SELECT * FROM conflict_checks WHERE id = ?', id))!), 201);
});

// ---- Pricing insight ----
commercial.get('/commercial/insights', requirePermission('reports.view'), async (c) => {
  if (noMoney(c)) return c.json({ error: NOT_ALLOWED }, 403);
  const access = c.get('access');
  const days = Math.min(730, Math.max(7, Number(c.req.query('days')) || 90));
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const industry = await orgIndustry();
  const settings = await commercialSettings(industry);
  const where = scopeWhere(access);
  const rows = await all(
    `SELECT o.claim_id, o.round, o.status, o.total, o.margin, o.sent_at, o.responded_at, o.client_amount, COALESCE(k.name, '') AS class_name
     FROM offers o JOIN claims c ON c.id = o.claim_id LEFT JOIN classes k ON k.id = c.class_id
     WHERE ${where.sql} AND o.sent_at IS NOT NULL AND (o.sent_at >= ? OR o.responded_at >= ?) ORDER BY o.round`,
    ...where.args, since, since,
  );
  const bills = await all(
    `SELECT b.claim_id, SUM(b.amount) AS billed, SUM(b.written_off) AS off FROM bills b JOIN claims c ON c.id = b.claim_id WHERE ${where.sql} GROUP BY b.claim_id`,
    ...where.args,
  );
  const billed = new Map(bills.map((row) => [row.claim_id as string, { billed: Number(row.billed), off: Number(row.off) }]));
  const firstSent = new Map<string, number>();
  for (const row of rows) if (!firstSent.has(row.claim_id)) firstSent.set(row.claim_id, Number(row.total));
  const accepted = rows.filter((row) => row.status === 'accepted' && row.responded_at >= since);
  const declined = rows.filter((row) => row.status === 'declined' && row.responded_at >= since);
  const open = rows.filter((row) => row.status === 'sent' || row.status === 'countered');
  const avg = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
  const realisation = (list: Row[]) => {
    let agreed = 0;
    let collected = 0;
    for (const row of list) {
      const bill = billed.get(row.claim_id);
      if (!bill) continue;
      agreed += Number(row.total);
      collected += bill.billed - bill.off;
    }
    return agreed ? (collected / agreed) * 100 : null;
  };
  const concession = (list: Row[]) => avg(list.map((row) => {
    const first = firstSent.get(row.claim_id) ?? Number(row.total);
    return first ? ((first - Number(row.total)) / first) * 100 : 0;
  }));
  const summary = (won: Row[], lost: Row[]) => ({
    won: won.length, lost: lost.length, winRate: won.length + lost.length ? (won.length / (won.length + lost.length)) * 100 : null,
    value: won.reduce((sum, row) => sum + Number(row.total), 0),
    margin: avg(won.filter((row) => row.margin != null).map((row) => Number(row.margin))),
    rounds: avg(won.map((row) => Number(row.round))), concession: concession(won), realisation: realisation(won),
  });
  const classes = [...new Set([...accepted, ...declined].map((row) => row.class_name as string))];
  const byClass = classes.map((name) => {
    const s = summary(accepted.filter((row) => row.class_name === name), declined.filter((row) => row.class_name === name));
    const watch: string[] = [];
    if (s.margin !== null && s.margin < settings.marginFloor) watch.push('Priced below the margin floor');
    if (s.realisation !== null && s.realisation < 85) watch.push('Losing value between agreed and billed');
    if (s.winRate !== null && s.won + s.lost >= 3 && s.winRate < 35) watch.push('Losing most offers');
    if (s.concession !== null && s.concession > 10) watch.push('Giving away more than 10% in negotiation');
    return { name: name || 'Type not chosen', ...s, watch };
  }).sort((a, b) => b.value - a.value);
  const weeks: { week: string; won: number; lost: number }[] = [];
  for (let i = Math.min(12, Math.ceil(days / 7)) - 1; i >= 0; i--) {
    const end = new Date(Date.now() - i * 7 * 864e5);
    const start = new Date(end.getTime() - 7 * 864e5).toISOString();
    const stop = end.toISOString();
    weeks.push({
      week: start.slice(0, 10),
      won: accepted.filter((row) => row.responded_at >= start && row.responded_at < stop).length,
      lost: declined.filter((row) => row.responded_at >= start && row.responded_at < stop).length,
    });
  }
  return c.json({
    days, currency: settings.currency, marginFloor: settings.marginFloor, pack: packFor(industry),
    overall: summary(accepted, declined), open: { count: open.length, value: open.reduce((sum, row) => sum + Number(row.total), 0) },
    byClass, weeks,
  });
});
