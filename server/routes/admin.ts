import { Hono } from 'hono';
import { packFor } from '../commercial.ts';
import { z } from 'zod';
import { can, scopeWhere } from '../access.ts';
import { testConnection } from '../ai.ts';
import { chooseIndustry, currentIndustry, currentOrganisation, stageLabels, statusLabels } from '../claims.ts';
import { config } from '../config.ts';
import { all, audit, count, get, orgId, run, setSetting, setting } from '../db.ts';
import { documentTypesFor } from '../doctypes.ts';
import { checkInboxNow, connectInbox, disconnectInbox, inboxView, setAcknowledgements } from '../email.ts';
import { actorName, requirePermission, requirePlatformAdmin, type Env } from '../http.ts';
import { industries, industryView } from '../industries.ts';
import { codeFrom, createOrganisation, OrgProblem } from '../orgs.ts';
import { directToStorage } from '../uploads.ts';
import { sendInvite } from './people.ts';

export const admin = new Hono<Env>();

admin.get('/meta', async (c) => {
  const access = c.get('access');
  const industry = await currentIndustry();
  const org = await currentOrganisation();
  const where = scopeWhere(access);
  const user = c.get('user');
  const [classes, waitingToSort, draftsToApprove, unread, approvals, myTasks, orgRow, offerApprovals] = await Promise.all([
    all('SELECT id, name FROM classes WHERE org_id = ? AND industry = ? ORDER BY name', orgId(), industry.id),
    can(access, 'intake.triage') ? count("SELECT COUNT(*) AS n FROM inbound WHERE org_id = ? AND status = 'waiting'", orgId()) : 0,
    can(access, 'requests.approve')
      ? count(`SELECT COUNT(*) AS n FROM document_requests r JOIN claims c ON c.id = r.claim_id WHERE ${where.sql} AND r.status IN ('draft','approved')`, ...where.args)
      : 0,
    count('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', user.id),
    can(access, 'decisions.approve')
      ? count(`SELECT COUNT(*) AS n FROM decisions d JOIN claims c ON c.id = d.claim_id WHERE ${where.sql} AND d.status = 'pending' AND d.requested_by_id <> ?${access.approvalLimit === null ? '' : ' AND d.amount <= ?'}`,
        ...where.args, user.id, ...(access.approvalLimit === null ? [] : [access.approvalLimit]))
      : 0,
    count('SELECT COUNT(*) AS n FROM tasks WHERE org_id = ? AND assignee_id = ? AND done_at IS NULL', orgId(), user.id),
    get('SELECT logo, brand_color FROM organisations WHERE id = ?', orgId()),
    can(access, 'offers.approve')
      ? count(`SELECT COUNT(*) AS n FROM offers o JOIN claims c ON c.id = o.claim_id WHERE ${where.sql} AND o.status = 'approval' AND (o.made_by_id IS NULL OR o.made_by_id <> ?)`, ...where.args, user.id)
      : 0,
  ]);
  const pack = packFor(industry);
  return c.json({
    documentTypes: documentTypesFor(industry),
    industry: industryView(industry),
    commercial: { desk: pack.desk, offer: pack.offer, tools: pack.tools },
    industries: Object.values(industries).map(({ id, name, blurb }) => ({ id, name, blurb })),
    stages: stageLabels,
    statuses: statusLabels,
    directUploads: directToStorage(),
    classes,
    ai: config.aiConfigured,
    aiName: { gemini: "Google's Gemini", anthropic: "Anthropic's Claude" }[config.provider],
    freeAiPlan: config.freeAiPlan,
    sending: Boolean(config.smtp),
    organisation: { id: org.id as string, name: org.name as string, code: org.code as string, logo: (orgRow?.logo as string) ?? '', color: (orgRow?.brand_color as string) ?? '' },
    counts: { waitingToSort, draftsToApprove, unread, approvals, myTasks, offerApprovals },
  });
});

// ---- Audit trail ----
admin.get('/audit', requirePermission('audit.view'), async (c) => {
  const claim = c.req.query('claim');
  const before = Number(c.req.query('before')) || 0;
  const limit = Math.min(Number(c.req.query('limit')) || 500, 1000);
  const entity = c.req.query('entity');
  const parts = ['org_id = ?'];
  const args: unknown[] = [orgId()];
  if (claim) { parts.push('claim_ref = ?'); args.push(claim); }
  if (entity) { parts.push('entity = ?'); args.push(entity); }
  if (before) { parts.push('id < ?'); args.push(before); }
  const rows = await all(`SELECT * FROM audit WHERE ${parts.join(' AND ')} ORDER BY id DESC LIMIT ?`, ...args, limit + 1);
  if (rows.length > limit) c.header('X-Next-Cursor', String(rows[limit - 1].id));
  return c.json(rows.slice(0, limit));
});

// ---- Organisation settings ----
admin.get('/settings', requirePermission('settings.manage'), async (c) => {
  const org = await currentOrganisation();
  return c.json({ retentionDays: Number(await setting('retention_days', '0')), name: org.name, code: org.code });
});

admin.put('/settings', requirePermission('settings.manage'), async (c) => {
  const body = z.object({ retentionDays: z.number().int().min(0).max(36500), name: z.string().trim().min(2).max(120).optional() }).parse(await c.req.json());
  await setSetting('retention_days', String(body.retentionDays));
  if (body.name) await run('UPDATE organisations SET name = ? WHERE id = ?', body.name, orgId());
  await audit(actorName(c), 'Changed retention period', null, body.retentionDays ? `${body.retentionDays} days` : 'Keep until deleted', 'settings');
  return c.json({ retentionDays: body.retentionDays });
});

admin.put('/settings/industry', requirePermission('settings.manage'), async (c) => {
  const { industry } = z.object({ industry: z.string().refine((id) => id in industries, 'Choose an industry from the list.') }).parse(await c.req.json());
  const chosen = await chooseIndustry(industry);
  await audit(actorName(c), 'Changed industry', null, chosen.name, 'settings');
  return c.json(industryView(chosen));
});

admin.get('/settings/inbox', requirePermission('inbox.manage'), async (c) => c.json(await inboxView()));

admin.put('/settings/inbox', requirePermission('inbox.manage'), async (c) => {
  const input = z.object({
    host: z.string().trim().max(200).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    user: z.string().trim().email('Enter the mailbox email address.').max(200),
    password: z.string().max(500),
    mailbox: z.string().trim().max(200).optional(),
  }).parse(await c.req.json());
  const problem = await connectInbox({ ...input, mailbox: input.mailbox || 'INBOX' });
  if (problem) return c.json({ error: problem }, 400);
  await audit(actorName(c), 'Connected email inbox', null, input.user, 'settings');
  return c.json(await inboxView());
});

admin.put('/settings/inbox/acknowledge', requirePermission('inbox.manage'), async (c) => {
  const { on } = z.object({ on: z.boolean() }).parse(await c.req.json());
  await setAcknowledgements(on);
  await audit(actorName(c), on ? 'Turned on automatic replies to senders' : 'Turned off automatic replies to senders', null, '', 'settings');
  return c.json(await inboxView());
});

admin.post('/settings/inbox/check', requirePermission('inbox.manage'), async (c) => {
  await checkInboxNow();
  await audit(actorName(c), 'Checked email inbox', null, '', 'settings');
  return c.json(await inboxView());
});

admin.delete('/settings/inbox', requirePermission('inbox.manage'), async (c) => {
  await disconnectInbox();
  await audit(actorName(c), 'Disconnected email inbox', null, '', 'settings');
  return c.json(await inboxView());
});

admin.post('/settings/test-ai', requirePermission('settings.manage'), async (c) => {
  if (!config.aiConfigured) return c.json({ ok: false, message: 'No AI key has been added yet.' });
  try {
    const model = await testConnection();
    return c.json({ ok: true, message: `Connected. Reading with ${model}.` });
  } catch (error) {
    console.error(error);
    const status = (error as { status?: number }).status;
    return c.json({ ok: false, message: status === 401 || status === 403 ? 'The key was refused. Check it and add it again.' : `The AI could not be reached${status ? ` (error ${status})` : ''}.` });
  }
});

// ---- The platform: organisations. Only the platform administrator, and never their files. ----
admin.get('/platform/organisations', requirePlatformAdmin, async (c) => {
  const rows = await all(
    `SELECT o.*, (SELECT COUNT(*) FROM users u WHERE u.org_id = o.id AND u.active = 1) AS people,
            (SELECT COUNT(*) FROM claims k WHERE k.org_id = o.id AND k.status <> 'handed_over') AS open_files
     FROM organisations o ORDER BY o.created_at`,
  );
  return c.json(rows.map((row) => ({
    id: row.id, name: row.name, code: row.code, industry: industries[row.industry]?.name ?? row.industry, status: row.status,
    people: Number(row.people), openFiles: Number(row.open_files), createdAt: row.created_at, isMine: row.id === c.get('user').org_id,
  })));
});

admin.post('/platform/organisations', requirePlatformAdmin, async (c) => {
  const body = z.object({
    name: z.string().trim().min(2, 'Give the organisation a name.').max(120),
    code: z.string().trim().regex(/^[A-Za-z]{2,6}$/, 'Use 2 to 6 letters for the code.').optional(),
    industry: z.string(),
    ownerName: z.string().trim().min(1, "Add the Owner's name.").max(120),
    ownerEmail: z.string().email("Enter the Owner's email address."),
    planId: z.string().optional(),
  }).parse(await c.req.json());
  try {
    const created = await createOrganisation({ ...body, code: body.code ?? codeFrom(body.name) }, actorName(c));
    const owner = await get('SELECT * FROM users WHERE id = ?', created.ownerId);
    const emailed = owner ? await sendInvite(owner, created.token, actorName(c)) : false;
    await audit(actorName(c), 'Created organisation', null, `${body.name} (${created.code})${emailed ? ', invitation emailed' : ''}`, 'organisation');
    return c.json({ ...created, inviteLink: `${config.publicUrl}/invite/${created.token}`, token: undefined, emailed }, 201);
  } catch (error) {
    if (error instanceof OrgProblem) return c.json({ error: error.message }, 409);
    throw error;
  }
});

admin.patch('/platform/organisations/:id', requirePlatformAdmin, async (c) => {
  const { status } = z.object({ status: z.enum(['active', 'suspended']) }).parse(await c.req.json());
  const org = await get('SELECT * FROM organisations WHERE id = ?', c.req.param('id'));
  if (!org) return c.json({ error: 'Organisation not found.' }, 404);
  if (org.id === c.get('user').org_id && status === 'suspended') return c.json({ error: 'You cannot suspend your own organisation.' }, 409);
  await run('UPDATE organisations SET status = ? WHERE id = ?', status, org.id);
  await audit(actorName(c), status === 'active' ? 'Reactivated organisation' : 'Suspended organisation', null, org.name, 'organisation');
  return c.json({ ok: true });
});
