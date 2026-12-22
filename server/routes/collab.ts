import { Hono } from 'hono';
import { z } from 'zod';
import { accessFor, canManageUser, canSeeClaim, scopeWhere } from '../access.ts';
import { assign } from '../allocation.ts';
import { checkPassword } from '../auth.ts';
import { all, audit, count, get, now, orgId, run, setting } from '../db.ts';
import { decisionView, DecisionProblem, makeDecision, OUTCOMES, settleDecision, withdrawDecision, type Outcome } from '../decisions.ts';
import { actorName, NOT_ALLOWED, requirePermission, visibleClaim, type Env } from '../http.ts';
import { industryOf } from '../industries.ts';
import { syncClaim } from '../lifecycle.ts';
import { notify, unreadCount } from '../notify.ts';
import { newSecret, otpauthUrl, checkCode, recoveryCodes } from '../totp.ts';

/** Working together on files (notes, mentions, tasks, decisions), the bell, a person's own security, and bulk actions. */
export const collab = new Hono<Env>();

// ---- The bell ----
collab.get('/notifications', async (c) => {
  const user = c.get('user');
  const rows = await all('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', user.id);
  return c.json({
    unread: await unreadCount(user.id),
    items: rows.map((row) => ({ id: row.id, kind: row.kind, title: row.title, body: row.body, link: row.link, claimId: row.claim_id, read: Boolean(row.read_at), at: row.created_at })),
  });
});
collab.post('/notifications/read', async (c) => {
  const { ids } = z.object({ ids: z.array(z.string()).max(200).optional() }).parse(await c.req.json().catch(() => ({})));
  const user = c.get('user');
  if (ids?.length) await run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`, now(), user.id, ...ids);
  else await run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now(), user.id);
  return c.json({ unread: await unreadCount(user.id) });
});

// ---- A person's own settings and security ----
collab.get('/me/security', async (c) => {
  const user = c.get('user');
  const sessions = await all('SELECT id, created_at, last_seen_at, user_agent, ip, method FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC', user.id, now());
  const policy = JSON.parse(await setting('security', '{}')) as { require2fa?: boolean };
  return c.json({
    twoStep: Boolean(user.totp_enabled), recoveryLeft: JSON.parse(user.recovery_json || '[]').length, required: Boolean(policy.require2fa),
    notifyEmail: Boolean(user.notify_email),
    sessions: sessions.map((row) => ({ id: row.id, createdAt: row.created_at, lastSeenAt: row.last_seen_at, device: row.user_agent, ip: row.ip, method: row.method, current: row.id === user.session_id })),
  });
});
collab.put('/me/preferences', async (c) => {
  const { notifyEmail } = z.object({ notifyEmail: z.boolean() }).parse(await c.req.json());
  await run('UPDATE users SET notify_email = ? WHERE id = ?', notifyEmail ? 1 : 0, c.get('user').id);
  return c.json({ ok: true });
});
collab.delete('/me/sessions/:id', async (c) => {
  const user = c.get('user');
  await run('DELETE FROM sessions WHERE user_id = ? AND id = ?', user.id, c.req.param('id'));
  await audit(user.name, 'Signed out one of their devices', null, '', 'person');
  return c.json({ ok: true });
});
collab.post('/me/sessions/end-others', async (c) => {
  const user = c.get('user');
  const ended = await run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, user.session_id ?? '');
  await audit(user.name, 'Signed out everywhere else', null, `${ended.changes} devices`, 'person');
  return c.json({ ended: ended.changes });
});

/** Step one of turning on an authenticator app: a new secret to scan. It is not used until a code from it is confirmed. */
collab.post('/me/two-step/start', async (c) => {
  const user = c.get('user');
  if (user.totp_enabled) return c.json({ error: 'Two-step sign-in is already on. Turn it off first to move to a new phone.' }, 409);
  const secret = newSecret();
  await run('UPDATE users SET totp_secret = ? WHERE id = ?', secret, user.id);
  return c.json({ secret, url: otpauthUrl(secret, user.email) });
});
collab.post('/me/two-step/confirm', async (c) => {
  const { code } = z.object({ code: z.string().min(6).max(10) }).parse(await c.req.json());
  const user = c.get('user');
  if (!user.totp_secret || user.totp_enabled) return c.json({ error: 'Start again from the beginning.' }, 409);
  if (!checkCode(user.totp_secret, code)) return c.json({ error: 'That code is not right. Check the phone’s clock and try the newest code.' }, 400);
  const { codes, hashes } = recoveryCodes();
  await run('UPDATE users SET totp_enabled = 1, recovery_json = ? WHERE id = ?', JSON.stringify(hashes), user.id);
  // Other devices signed in with the password alone are signed out.
  await run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', user.id, user.session_id ?? '');
  await audit(user.name, 'Turned on two-step sign-in', null, '', 'person');
  return c.json({ recoveryCodes: codes });
});
collab.post('/me/two-step/recovery', async (c) => {
  const { password } = z.object({ password: z.string() }).parse(await c.req.json());
  const user = c.get('user');
  if (!user.totp_enabled) return c.json({ error: 'Two-step sign-in is off.' }, 409);
  if (!(await checkPassword(password, user.password_hash))) return c.json({ error: 'Your password is not right.' }, 400);
  const { codes, hashes } = recoveryCodes();
  await run('UPDATE users SET recovery_json = ? WHERE id = ?', JSON.stringify(hashes), user.id);
  await audit(user.name, 'Made new recovery codes', null, '', 'person');
  return c.json({ recoveryCodes: codes });
});
collab.post('/me/two-step/off', async (c) => {
  const { password } = z.object({ password: z.string() }).parse(await c.req.json());
  const user = c.get('user');
  const policy = JSON.parse(await setting('security', '{}')) as { require2fa?: boolean };
  if (policy.require2fa) return c.json({ error: 'Your organisation requires two-step sign-in.' }, 409);
  if (!(await checkPassword(password, user.password_hash))) return c.json({ error: 'Your password is not right.' }, 400);
  await run("UPDATE users SET totp_enabled = 0, totp_secret = '', recovery_json = '[]' WHERE id = ?", user.id);
  await audit(user.name, 'Turned off two-step sign-in', null, '', 'person');
  return c.json({ ok: true });
});
/** For someone who lost their phone and their recovery codes. Their manager clears it and they set it up again. */
collab.post('/users/:id/two-step/reset', requirePermission('users.manage'), async (c) => {
  const target = await get('SELECT * FROM users WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!target || !(await canManageUser(c.get('access'), target))) return c.json({ error: NOT_ALLOWED }, 403);
  await run("UPDATE users SET totp_enabled = 0, totp_secret = '', recovery_json = '[]' WHERE id = ?", target.id);
  await run('DELETE FROM sessions WHERE user_id = ?', target.id);
  await audit(actorName(c), 'Cleared two-step sign-in for someone', null, target.email, 'person');
  return c.json({ ok: true });
});

// ---- Notes, mentions and tasks on a file ----
const personRow = (row: Record<string, any>) => ({ id: row.id as string, name: row.name as string });

collab.get('/claims/:id/activity', requirePermission('files.view'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const [notes, tasks, decisions, people] = await Promise.all([
    all('SELECT * FROM notes WHERE claim_id = ? ORDER BY created_at DESC LIMIT 200', claim.id),
    all('SELECT t.*, u.name AS assignee FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id WHERE t.claim_id = ? ORDER BY t.done_at IS NOT NULL, t.due_at IS NULL, t.due_at, t.created_at', claim.id),
    all('SELECT * FROM decisions WHERE claim_id = ? ORDER BY created_at DESC', claim.id),
    all('SELECT id, name FROM users WHERE org_id = ? AND active = 1 ORDER BY name', orgId()),
  ]);
  const access = c.get('access');
  return c.json({
    notes: notes.map((row) => ({ id: row.id, author: row.author, authorId: row.author_id, body: row.body, mentions: JSON.parse(row.mentions_json), at: row.created_at })),
    tasks: tasks.map((row) => ({ id: row.id, title: row.title, assigneeId: row.assignee_id, assignee: row.assignee, dueAt: row.due_at, doneAt: row.done_at, doneBy: row.done_by, createdBy: row.created_by, at: row.created_at })),
    decisions: decisions.map(decisionView),
    people: people.map(personRow),
    outcomes: OUTCOMES,
    me: { limit: access.approvalLimit, canDecide: access.permissions.has('decisions.make'), canApprove: access.permissions.has('decisions.approve'), canWrite: access.permissions.has('notes.write') },
  });
});

/** @Name in the text, or the people picked from the list. Only people who can see the file are told. */
async function mentioned(text: string, picked: string[], claimId: string) {
  const people = await all('SELECT * FROM users WHERE org_id = ? AND active = 1', orgId());
  const lower = text.toLowerCase();
  const found = people.filter((person) => picked.includes(person.id) || lower.includes(`@${String(person.name).toLowerCase()}`));
  const out = [];
  for (const person of found) if (await canSeeClaim(await accessFor(person), claimId)) out.push(person);
  return out;
}

collab.post('/claims/:id/notes', requirePermission('notes.write'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({ body: z.string().trim().min(1, 'Write something first.').max(5000), mentions: z.array(z.string()).max(30).default([]) }).parse(await c.req.json());
  const user = c.get('user');
  const people = await mentioned(body.body, body.mentions, claim.id);
  const id = crypto.randomUUID();
  await run('INSERT INTO notes (id, org_id, claim_id, author_id, author, body, mentions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), claim.id, user.id, user.name, body.body, JSON.stringify(people.map(personRow)), now());
  await run('UPDATE claims SET updated_at = ? WHERE id = ?', now(), claim.id);
  await audit(user.name, 'Added a note', claim.ref, people.length ? `Mentioned ${people.map((p) => p.name).join(', ')}` : '', 'file');
  await notify(people.map((p) => p.id), { kind: 'mention', title: `${user.name} mentioned you on ${claim.ref}`, body: body.body.slice(0, 500), claimId: claim.id }, user.id);
  return c.json({ id, unseen: body.mentions.length + (body.body.match(/@/g)?.length ?? 0) > people.length ? 'Some people were not told because they cannot see this file.' : '' }, 201);
});

collab.post('/claims/:id/tasks', requirePermission('notes.write'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({
    title: z.string().trim().min(2, 'Say what needs doing.').max(300), assigneeId: z.string().nullable().default(null),
    dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/, 'Use a full date.').nullable().default(null),
  }).parse(await c.req.json());
  const user = c.get('user');
  let assignee = null;
  if (body.assigneeId) {
    assignee = await get('SELECT * FROM users WHERE id = ? AND org_id = ? AND active = 1', body.assigneeId, orgId());
    if (!assignee) return c.json({ error: 'Choose someone from the list.' }, 400);
    if (!(await canSeeClaim(await accessFor(assignee), claim.id))) return c.json({ error: `${assignee.name} cannot see this file, so cannot be given a task on it.` }, 400);
  }
  const due = body.dueAt ? new Date(body.dueAt.length === 10 ? `${body.dueAt}T17:00:00` : body.dueAt).toISOString() : null;
  const id = crypto.randomUUID();
  await run('INSERT INTO tasks (id, org_id, claim_id, title, assignee_id, due_at, created_by_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), claim.id, body.title, assignee?.id ?? null, due, user.id, user.name, now());
  await audit(user.name, 'Set a task', claim.ref, `${body.title}${assignee ? ` for ${assignee.name}` : ''}`, 'file');
  if (assignee) await notify([assignee.id], { kind: 'task', title: `${user.name} gave you a task on ${claim.ref}`, body: `${body.title}${due ? `\nDue ${due.slice(0, 10)}` : ''}`, claimId: claim.id }, user.id);
  return c.json({ id }, 201);
});

collab.patch('/tasks/:id', requirePermission('files.view'), async (c) => {
  const { done } = z.object({ done: z.boolean() }).parse(await c.req.json());
  const task = await get('SELECT t.*, c.ref FROM tasks t JOIN claims c ON c.id = t.claim_id WHERE t.id = ? AND t.org_id = ?', c.req.param('id'), orgId());
  if (!task || !(await canSeeClaim(c.get('access'), task.claim_id))) return c.json({ error: 'Task not found.' }, 404);
  const user = c.get('user');
  if (task.assignee_id !== user.id && task.created_by_id !== user.id && !c.get('access').permissions.has('notes.write')) return c.json({ error: NOT_ALLOWED }, 403);
  await run('UPDATE tasks SET done_at = ?, done_by = ? WHERE id = ?', done ? now() : null, done ? user.name : null, task.id);
  await audit(user.name, done ? 'Finished a task' : 'Reopened a task', task.ref, task.title, 'file');
  if (done && task.created_by_id && task.created_by_id !== user.id) await notify([task.created_by_id], { kind: 'task', title: `${user.name} finished a task on ${task.ref}`, body: task.title, claimId: task.claim_id });
  return c.json({ ok: true });
});

/** Everything waiting for this person: their open tasks and the decisions they could approve. */
collab.get('/my-work', async (c) => {
  const access = c.get('access');
  const user = c.get('user');
  const where = scopeWhere(access);
  const tasks = await all(
    `SELECT t.*, c.ref FROM tasks t JOIN claims c ON c.id = t.claim_id WHERE t.org_id = ? AND t.assignee_id = ? AND t.done_at IS NULL AND ${where.sql} ORDER BY t.due_at IS NULL, t.due_at LIMIT 200`,
    orgId(), user.id, ...where.args,
  );
  const pending = access.permissions.has('decisions.approve')
    ? await all(`SELECT d.*, c.ref FROM decisions d JOIN claims c ON c.id = d.claim_id WHERE d.org_id = ? AND d.status = 'pending' AND d.requested_by_id <> ? AND ${where.sql} ORDER BY d.created_at`, orgId(), user.id, ...where.args)
    : [];
  const mine = await all("SELECT d.*, c.ref FROM decisions d JOIN claims c ON c.id = d.claim_id WHERE d.org_id = ? AND d.requested_by_id = ? AND d.status = 'pending'", orgId(), user.id);
  const overdue = await count(`SELECT COUNT(*) AS n FROM claims c WHERE ${where.sql} AND c.assigned_to = ? AND c.status <> 'handed_over' AND c.due_at <= ?`, ...where.args, user.id, now());
  return c.json({
    tasks: tasks.map((row) => ({ id: row.id, title: row.title, ref: row.ref, claimId: row.claim_id, dueAt: row.due_at, createdBy: row.created_by })),
    approvals: pending.filter((row) => access.approvalLimit === null || Number(row.amount) <= access.approvalLimit).map(decisionView),
    waitingOnOthers: mine.map(decisionView),
    overdue,
  });
});

// ---- Decisions ----
collab.post('/claims/:id/decisions', requirePermission('decisions.make'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({
    outcome: z.enum(Object.keys(OUTCOMES) as [Outcome, ...Outcome[]]), amount: z.number().min(0).max(1e12).default(0), note: z.string().max(3000).default(''),
  }).parse(await c.req.json());
  if ((body.outcome === 'approve' || body.outcome === 'partial') && !body.amount) return c.json({ error: `Enter the ${industryOf(claim).words.value.toLowerCase()} decided.` }, 400);
  try {
    return c.json(await makeDecision(claim, c.get('access'), body, actorName(c)), 201);
  } catch (error) {
    if (error instanceof DecisionProblem) return c.json({ error: error.message }, 409);
    throw error;
  }
});
for (const [path, approve] of [['approve', true], ['reject', false]] as const) {
  collab.post(`/decisions/:id/${path}`, requirePermission('decisions.approve'), async (c) => {
    const decision = await get('SELECT claim_id FROM decisions WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
    if (!decision || !(await canSeeClaim(c.get('access'), decision.claim_id))) return c.json({ error: 'Decision not found.' }, 404);
    const { note } = z.object({ note: z.string().max(2000).default('') }).parse(await c.req.json().catch(() => ({})));
    if (!approve && !note.trim()) return c.json({ error: 'Say why, so they know what to change.' }, 400);
    try {
      return c.json(await settleDecision(c.req.param('id')!, c.get('access'), approve, note, actorName(c)));
    } catch (error) {
      if (error instanceof DecisionProblem) return c.json({ error: error.message }, 409);
      throw error;
    }
  });
}
collab.post('/decisions/:id/withdraw', requirePermission('decisions.make', 'decisions.approve'), async (c) => {
  try {
    await withdrawDecision(c.req.param('id')!, c.get('access'), actorName(c));
    return c.json({ ok: true });
  } catch (error) {
    if (error instanceof DecisionProblem) return c.json({ error: error.message }, 409);
    throw error;
  }
});

// ---- Bulk actions from the desk ----
collab.post('/claims/bulk', requirePermission('files.view'), async (c) => {
  const body = z.object({
    ids: z.array(z.string()).min(1, 'Choose some files first.').max(500),
    action: z.enum(['assign', 'unassign', 'handover']),
    userId: z.string().optional(), reason: z.string().max(300).default(''),
  }).parse(await c.req.json());
  const access = c.get('access');
  if ((body.action === 'assign' || body.action === 'unassign') && !access.permissions.has('allocation.assign')) return c.json({ error: NOT_ALLOWED }, 403);
  if (body.action === 'handover' && !access.permissions.has('files.handover')) return c.json({ error: NOT_ALLOWED }, 403);
  if (body.action === 'assign' && !body.userId) return c.json({ error: 'Choose who gets them.' }, 400);
  const where = scopeWhere(access);
  const claims = await all(`SELECT c.* FROM claims c WHERE c.id IN (${body.ids.map(() => '?').join(',')}) AND ${where.sql}`, ...body.ids, ...where.args);
  let done = 0;
  for (const claim of claims) {
    if (body.action === 'handover') {
      if (claim.handed_over_at) continue;
      await run('UPDATE claims SET handed_over_at = ?, updated_at = ? WHERE id = ?', now(), now(), claim.id);
      await audit(actorName(c), 'Handed over (several at once)', claim.ref, '', 'file');
      await syncClaim(claim.id);
      done++;
    } else if (await assign(claim.id, body.action === 'assign' ? body.userId! : null, body.reason || (body.action === 'assign' ? 'Moved with others from the desk' : 'Taken back with others'), actorName(c))) {
      done++;
    }
  }
  return c.json({ done, skipped: body.ids.length - done });
});
