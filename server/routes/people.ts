import { Hono, type Context } from 'hono';
import { checkUserLimit } from '../platform.ts';
import { z } from 'zod';
import { can, canManageUser, cannotGrant, roleShape, scopeWhere, type Access } from '../access.ts';
import { checkPassword, createInvitation, createUser, endAllSessions, hashPassword, roleByKey, temporaryPassword } from '../auth.ts';
import { config } from '../config.ts';
import { all, audit, count, get, now, orgId, run, type Row } from '../db.ts';
import { actorName, NOT_ALLOWED, requirePermission, type Env } from '../http.ts';
import { isPermission, isSensitiveField, PERMISSION_GROUPS, SCOPE_LABELS, SCOPES, SENSITIVE_FIELDS, scopeRank } from '../permissions.ts';

export const people = new Hono<Env>();

const password = z.string().min(10, 'Use at least 10 characters.').max(200);
const parse = (text: unknown) => JSON.parse(String(text || '[]'));

export function publicUser(user: Row, role?: Row) {
  return {
    id: user.id as string, email: user.email as string, name: user.name as string,
    role: (role?.name as string | undefined) ?? '', roleId: user.role_id as string | null, roleKey: (role?.key as string | undefined) ?? '',
    teamId: user.team_id as string | null, managerId: user.manager_id as string | null, title: user.title as string,
    skills: parse(user.skills_json) as string[], capacity: Number(user.capacity ?? 1), available: Boolean(user.available), active: Boolean(user.active),
    lastLoginAt: user.last_login_at as string | null, mustChangePassword: Boolean(user.must_change_password), platformAdmin: Boolean(user.platform_admin),
  };
}

export async function meView(access: Access) {
  const role = access.roleId ? await get('SELECT * FROM roles WHERE id = ?', access.roleId) : undefined;
  const org = await get('SELECT id, name, code, industry, status FROM organisations WHERE id = ?', access.orgId);
  return {
    ...publicUser(access.user, role),
    permissions: [...access.permissions], scope: access.scope, hiddenFields: [...access.hidden], isOwner: access.isOwner,
    approvalLimit: access.approvalLimit, twoStep: Boolean(access.user.totp_enabled),
    // The organisation requires two-step sign-in and this person has not set it up yet: the app asks before anything else.
    needsTwoStep: !access.user.support && !access.user.totp_enabled && (JSON.parse((await get('SELECT value FROM settings WHERE key = ?', `o:${access.orgId}:security`))?.value ?? '{}') as { require2fa?: boolean }).require2fa === true,
    organisation: org ? { id: org.id as string, name: org.name as string, code: org.code as string } : null,
    support: (access.user.support as { level: string; expiresAt: string } | undefined) ?? null,
  };
}

const inviteLink = (token: string) => `${config.publicUrl}/invite/${token}`;

export async function sendInvite(user: Row, token: string, by: string) {
  const { canSend, sendEmail } = await import('../email.ts');
  if (!config.smtp && !(await canSend())) return false;
  const org = await get('SELECT name FROM organisations WHERE id = ?', user.org_id);
  const text = [
    `Hello ${user.name},`, '', `${by} has added you to ${org?.name ?? 'your organisation'} on ClaimsFlow.`, '',
    'Choose your password here. The link works once, for 7 days:', inviteLink(token), '', 'If you did not expect this, you can ignore this email.',
  ].join('\n');
  try {
    if (config.smtp) await sendEmail(user.email, 'You have been added to ClaimsFlow', text);
    else {
      const { sendFromClaims } = await import('../email.ts');
      await sendFromClaims({ to: user.email, subject: 'You have been added to ClaimsFlow', text });
    }
    return true;
  } catch (error) {
    console.error('Invitation not sent:', error);
    return false;
  }
}

const roleRow = (id: string | null | undefined) => (id ? get('SELECT * FROM roles WHERE id = ? AND org_id = ?', id, orgId()) : Promise.resolve(undefined));
const ownersLeft = (exceptId: string) =>
  count("SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE u.org_id = ? AND u.active = 1 AND r.key = 'owner' AND u.id <> ?", orgId(), exceptId);

// ---- Me ----
people.get('/me', async (c) => c.json(await meView(c.get('access'))));

people.post('/me/password', async (c) => {
  const body = z.object({ current: z.string(), next: password }).parse(await c.req.json());
  const user = c.get('user');
  if (!(await checkPassword(body.current, user.password_hash))) return c.json({ error: 'Your current password is not right.' }, 400);
  await run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', await hashPassword(body.next), user.id);
  await audit(user.name, 'Changed own password', null, '', 'person');
  return c.json({ ok: true });
});

people.put('/me/available', async (c) => {
  const { available } = z.object({ available: z.boolean() }).parse(await c.req.json());
  await run('UPDATE users SET available = ? WHERE id = ?', available ? 1 : 0, c.get('user').id);
  await audit(actorName(c), available ? 'Marked themselves available' : 'Marked themselves away', null, '', 'person');
  return c.json({ ok: true });
});

// ---- The permission catalogue, for the role editor ----
people.get('/permissions', requirePermission('roles.manage', 'users.manage'), (c) => c.json({
  groups: PERMISSION_GROUPS.map((group) => ({ id: group.id, label: group.label, permissions: group.permissions.map(([id, label]) => ({ id, label })) })),
  scopes: SCOPES.map((id) => ({ id, label: SCOPE_LABELS[id] })),
  sensitive: SENSITIVE_FIELDS.map(({ id, label }) => ({ id, label })),
}));

// ---- People ----
people.get('/users', requirePermission('users.manage', 'allocation.view'), async (c) => {
  const access = c.get('access');
  const [users, roles] = await Promise.all([all('SELECT * FROM users WHERE org_id = ? ORDER BY name', orgId()), all('SELECT * FROM roles WHERE org_id = ?', orgId())]);
  const byId = new Map(roles.map((role) => [role.id as string, role]));
  const rows = await Promise.all(users.map(async (user) => ({ ...publicUser(user, byId.get(user.role_id)), manageable: await canManageUser(access, user), isMe: user.id === access.user.id })));
  return c.json(rows);
});

const NewPerson = z.object({
  email: z.string().email('Enter a valid email address.'),
  name: z.string().trim().min(1, 'Add their name.').max(120),
  roleId: z.string().optional(),
  /** Kept for older clients and scripts: manager or handler. */
  role: z.enum(['manager', 'handler']).optional(),
  teamId: z.string().nullable().optional(),
  managerId: z.string().nullable().optional(),
  title: z.string().max(120).optional(),
  skills: z.array(z.string()).max(50).optional(),
  capacity: z.number().min(0.1).max(10).optional(),
  password: password.optional(),
});

async function checkPlacement(c: Context<Env>, teamId: string | null | undefined, managerId: string | null | undefined): Promise<string> {
  const access = c.get('access');
  if (teamId) {
    if (!(await get('SELECT 1 AS x FROM teams WHERE id = ? AND org_id = ?', teamId, orgId()))) return 'That team does not exist.';
    if (access.scope !== 'all' && !access.isOwner && !access.teamIds.includes(teamId)) return 'You can only place people in your own team or the teams under it.';
  }
  if (managerId && !(await get('SELECT 1 AS x FROM users WHERE id = ? AND org_id = ?', managerId, orgId()))) return 'That manager does not exist.';
  return '';
}

people.post('/users', requirePermission('users.manage'), async (c) => {
  const access = c.get('access');
  const body = NewPerson.parse(await c.req.json());
  const email = body.email.toLowerCase().trim();
  if (await get('SELECT 1 AS x FROM users WHERE email = ?', email)) return c.json({ error: 'That email already has an account.' }, 409);
  const overLimit = await checkUserLimit(orgId());
  if (overLimit) return c.json({ error: overLimit }, 402);
  const role = body.roleId ? await roleRow(body.roleId) : await roleByKey(orgId(), body.role === 'manager' ? 'manager' : 'officer');
  if (!role) return c.json({ error: 'Choose a user type.' }, 400);
  const refused = cannotGrant(access, roleShape(role));
  if (refused) return c.json({ error: refused }, 403);
  // People added by someone without an organisation-wide view report to them and join their team, so they stay under them.
  const narrow = access.scope !== 'all' && !access.isOwner;
  const teamId = body.teamId ?? (narrow ? access.user.team_id : null);
  const managerId = body.managerId ?? (narrow ? access.user.id : null);
  const placement = await checkPlacement(c, teamId, managerId);
  if (placement) return c.json({ error: placement }, 400);
  const user = await createUser({
    orgId: orgId(), email, name: body.name, roleId: role.id, password: body.password ?? temporaryPassword(), mustChange: !body.password,
    teamId, managerId, title: body.title, skills: body.skills, capacity: body.capacity,
  });
  let link: string | null = null;
  let emailed = false;
  if (!body.password) {
    const token = await createInvitation(user.id);
    link = inviteLink(token);
    emailed = await sendInvite(user, token, actorName(c));
  }
  await audit(actorName(c), 'Added a person', null, `${user.email} as ${role.name}${emailed ? ', invitation emailed' : ''}`, 'person');
  return c.json({ ...publicUser(user, role), inviteLink: link, invitationEmailed: emailed }, 201);
});

const PersonChange = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  roleId: z.string().optional(),
  role: z.enum(['manager', 'handler']).optional(),
  teamId: z.string().nullable().optional(),
  managerId: z.string().nullable().optional(),
  title: z.string().max(120).optional(),
  skills: z.array(z.string()).max(50).optional(),
  capacity: z.number().min(0.1).max(10).optional(),
  available: z.boolean().optional(),
  active: z.boolean().optional(),
  password: password.optional(),
});

people.patch('/users/:id', requirePermission('users.manage'), async (c) => {
  const access = c.get('access');
  const target = await get('SELECT * FROM users WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!target) return c.json({ error: 'Person not found.' }, 404);
  const body = PersonChange.parse(await c.req.json());
  const currentRole = await roleRow(target.role_id);
  const nextRole = body.roleId ? await roleRow(body.roleId) : body.role ? await roleByKey(orgId(), body.role === 'manager' ? 'manager' : 'officer') : currentRole;
  if ((body.roleId || body.role) && !nextRole) return c.json({ error: 'Choose a user type.' }, 400);
  if (target.id === access.user.id) {
    if (Object.keys(body).some((key) => !['name', 'available', 'title'].includes(key))) {
      return c.json({ error: target.active && body.active === false ? 'There must always be at least one manager. You cannot deactivate yourself.' : 'Ask someone above you to change your own access.' }, body.active === false ? 409 : 403);
    }
  } else if (!(await canManageUser(access, target))) {
    return c.json({ error: NOT_ALLOWED }, 403);
  }
  // Nobody can remove the last Owner, including themselves.
  const staysOwner = nextRole?.key === 'owner' && (body.active ?? Boolean(target.active));
  if (currentRole?.key === 'owner' && target.active && !staysOwner && (await ownersLeft(target.id)) < 1) {
    return c.json({ error: 'There must always be at least one Owner, so this would leave the organisation without a manager.' }, 409);
  }
  if (nextRole && nextRole.id !== target.role_id) {
    const refused = cannotGrant(access, roleShape(nextRole));
    if (refused) return c.json({ error: refused }, 403);
  }
  const placement = await checkPlacement(c, body.teamId, body.managerId);
  if (placement) return c.json({ error: placement }, 400);
  if (body.managerId === target.id) return c.json({ error: 'Someone cannot report to themselves.' }, 400);

  const sets: [string, unknown][] = [];
  if (body.name !== undefined) sets.push(['name', body.name]);
  if (nextRole && nextRole.id !== target.role_id) sets.push(['role_id', nextRole.id]);
  if (body.teamId !== undefined) sets.push(['team_id', body.teamId]);
  if (body.managerId !== undefined) sets.push(['manager_id', body.managerId]);
  if (body.title !== undefined) sets.push(['title', body.title]);
  if (body.skills !== undefined) sets.push(['skills_json', JSON.stringify(body.skills)]);
  if (body.capacity !== undefined) sets.push(['capacity', body.capacity]);
  if (body.available !== undefined) sets.push(['available', body.available ? 1 : 0]);
  if (body.active !== undefined) sets.push(['active', body.active ? 1 : 0]);
  if (body.password) sets.push(['password_hash', await hashPassword(body.password)]);
  if (sets.length) await run(`UPDATE users SET ${sets.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`, ...sets.map(([, value]) => value), target.id);
  if (body.password || body.active === false || (nextRole && nextRole.id !== target.role_id)) await endAllSessions(target.id);
  if (body.active === false) {
    // Their open files go back for allocation rather than sitting with someone who has left.
    await run("UPDATE claims SET assigned_to = NULL, assignment_reason = 'Previous holder deactivated', status = 'ready' WHERE assigned_to = ? AND status IN ('allocated','in_progress')", target.id);
  }
  await audit(actorName(c), 'Changed a person', null, `${target.email}: ${Object.keys(body).join(', ')}`, 'person');
  const fresh = (await get('SELECT * FROM users WHERE id = ?', target.id))!;
  return c.json(publicUser(fresh, await roleRow(fresh.role_id)));
});

/** A new one-time link, to resend an invitation or let someone who is locked out choose a new password. */
people.post('/users/:id/invite', requirePermission('users.manage'), async (c) => {
  const target = await get('SELECT * FROM users WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!target) return c.json({ error: 'Person not found.' }, 404);
  if (!(await canManageUser(c.get('access'), target))) return c.json({ error: NOT_ALLOWED }, 403);
  const token = await createInvitation(target.id);
  const emailed = await sendInvite(target, token, actorName(c));
  await audit(actorName(c), 'Sent a new sign-in link', null, target.email, 'person');
  return c.json({ inviteLink: inviteLink(token), invitationEmailed: emailed });
});

// ---- User types (roles) ----
const RoleInput = z.object({
  name: z.string().trim().min(2, 'Give it a name.').max(60),
  description: z.string().max(300).default(''),
  permissions: z.array(z.string().refine(isPermission, 'Unknown permission.')).max(100),
  scope: z.enum(SCOPES),
  classes: z.array(z.string()).max(100).default([]),
  hidden: z.array(z.string().refine(isSensitiveField, 'Unknown detail.')).max(10).default([]),
  /** The largest amount this type may decide alone. Null means no limit. */
  limit: z.number().min(0).nullable().default(null),
});

const roleView = (role: Row, access: Access, members: number) => {
  const shape = roleShape(role);
  return {
    id: role.id as string, key: role.key as string, name: role.name as string, description: role.description as string,
    permissions: shape.permissions, scope: shape.scope, classes: shape.classes, hidden: shape.hidden, limit: shape.limit, isSystem: Boolean(role.is_system), members,
    // Whether this person may give the role to someone, and change it.
    grantable: !cannotGrant(access, shape),
    editable: can(access, 'roles.manage') && role.key !== 'owner' && role.id !== access.roleId && !cannotGrant(access, shape),
  };
};

people.get('/roles', requirePermission('roles.manage', 'users.manage', 'allocation.rules'), async (c) => {
  const access = c.get('access');
  const [roles, counts] = await Promise.all([
    all('SELECT * FROM roles WHERE org_id = ? ORDER BY is_system DESC, created_at', orgId()),
    all('SELECT role_id, COUNT(*) AS n FROM users WHERE org_id = ? AND active = 1 GROUP BY role_id', orgId()),
  ]);
  const members = new Map(counts.map((row) => [row.role_id as string, Number(row.n)]));
  return c.json(roles.map((role) => roleView(role, access, members.get(role.id) ?? 0)));
});

async function checkClasses(classes: string[]) {
  if (!classes.length) return true;
  return (await count(`SELECT COUNT(*) AS n FROM classes WHERE org_id = ? AND id IN (${classes.map(() => '?').join(',')})`, orgId(), ...classes)) === classes.length;
}

people.post('/roles', requirePermission('roles.manage'), async (c) => {
  const access = c.get('access');
  const body = RoleInput.parse(await c.req.json());
  const refused = cannotGrant(access, body);
  if (refused) return c.json({ error: refused }, 403);
  if (!(await checkClasses(body.classes))) return c.json({ error: 'Choose file types from the list.' }, 400);
  if (await get('SELECT 1 AS x FROM roles WHERE org_id = ? AND lower(name) = lower(?)', orgId(), body.name)) return c.json({ error: 'There is already a user type with that name.' }, 409);
  const id = crypto.randomUUID();
  await run(
    `INSERT INTO roles (id, org_id, key, name, description, permissions_json, scope, classes_json, hidden_fields_json, approval_limit, created_by, created_at) VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, orgId(), body.name, body.description, JSON.stringify([...new Set(body.permissions)]), body.scope, JSON.stringify(body.classes), JSON.stringify(body.hidden), body.limit, access.user.id, now(),
  );
  await audit(actorName(c), 'Created a user type', null, `${body.name}: ${body.permissions.length} permissions, sees ${body.scope}`, 'role');
  return c.json(roleView((await get('SELECT * FROM roles WHERE id = ?', id))!, access, 0), 201);
});

people.put('/roles/:id', requirePermission('roles.manage'), async (c) => {
  const access = c.get('access');
  const role = await roleRow(c.req.param('id'));
  if (!role) return c.json({ error: 'User type not found.' }, 404);
  if (role.key === 'owner') return c.json({ error: 'The Owner type always has every permission, and cannot be changed.' }, 409);
  if (role.id === access.roleId && !access.isOwner) return c.json({ error: 'You cannot change your own user type. Ask someone above you.' }, 403);
  const before = cannotGrant(access, roleShape(role));
  if (before) return c.json({ error: `You cannot change a user type with more access than you. ${before}` }, 403);
  const body = RoleInput.parse(await c.req.json());
  const refused = cannotGrant(access, body);
  if (refused) return c.json({ error: refused }, 403);
  if (!(await checkClasses(body.classes))) return c.json({ error: 'Choose file types from the list.' }, 400);
  if (await get('SELECT 1 AS x FROM roles WHERE org_id = ? AND lower(name) = lower(?) AND id <> ?', orgId(), body.name, role.id)) return c.json({ error: 'There is already a user type with that name.' }, 409);
  await run('UPDATE roles SET name = ?, description = ?, permissions_json = ?, scope = ?, classes_json = ?, hidden_fields_json = ?, approval_limit = ? WHERE id = ?',
    body.name, body.description, JSON.stringify([...new Set(body.permissions)]), body.scope, JSON.stringify(body.classes), JSON.stringify(body.hidden), body.limit, role.id);
  const old = roleShape(role);
  const added = body.permissions.filter((p) => !old.permissions.includes(p as string));
  const removed = old.permissions.filter((p) => !(body.permissions as string[]).includes(p));
  await audit(actorName(c), 'Changed a user type', null,
    `${body.name}.${added.length ? ` Added: ${added.join(', ')}.` : ''}${removed.length ? ` Removed: ${removed.join(', ')}.` : ''}${old.scope !== body.scope ? ` Sees ${body.scope} instead of ${old.scope}.` : ''}${old.limit !== body.limit ? ` Approval limit ${body.limit ?? 'none'}.` : ''}`, 'role');
  const members = await count('SELECT COUNT(*) AS n FROM users WHERE role_id = ? AND active = 1', role.id);
  return c.json(roleView((await get('SELECT * FROM roles WHERE id = ?', role.id))!, access, members));
});

people.delete('/roles/:id', requirePermission('roles.manage'), async (c) => {
  const access = c.get('access');
  const role = await roleRow(c.req.param('id'));
  if (!role) return c.json({ error: 'User type not found.' }, 404);
  if (role.key === 'owner') return c.json({ error: 'The Owner type cannot be deleted.' }, 409);
  if (cannotGrant(access, roleShape(role))) return c.json({ error: NOT_ALLOWED }, 403);
  const members = await count('SELECT COUNT(*) AS n FROM users WHERE role_id = ?', role.id);
  if (members) return c.json({ error: `${members} ${members === 1 ? 'person has' : 'people have'} this type. Give them another one first.` }, 409);
  await run('DELETE FROM roles WHERE id = ?', role.id);
  await audit(actorName(c), 'Deleted a user type', null, role.name, 'role');
  return c.json({ ok: true });
});

/** What someone with this type would see: how many files, and which details are hidden. */
people.get('/roles/:id/preview', requirePermission('roles.manage', 'users.manage'), async (c) => {
  const role = await roleRow(c.req.param('id'));
  if (!role) return c.json({ error: 'User type not found.' }, 404);
  const shape = roleShape(role);
  const pretend: Access = {
    ...c.get('access'), roleId: role.id, roleKey: role.key, roleName: role.name, isOwner: role.key === 'owner',
    permissions: new Set(shape.permissions as never[]), scope: shape.scope as Access['scope'], classes: shape.classes, hidden: new Set(shape.hidden as never[]),
  };
  const where = scopeWhere({ ...pretend, scope: shape.scope === 'own' ? 'all' : (shape.scope as Access['scope']) });
  const files = await count(`SELECT COUNT(*) AS n FROM claims c WHERE ${where.sql} AND c.handed_over_at IS NULL`, ...where.args);
  const labels = new Map(PERMISSION_GROUPS.flatMap((group) => group.permissions.map(([id, label]) => [id as string, label as string])));
  return c.json({
    scope: SCOPE_LABELS[shape.scope as keyof typeof SCOPE_LABELS],
    openFiles: shape.scope === 'own' ? null : files,
    can: shape.permissions.map((p) => labels.get(p) ?? p),
    hidden: SENSITIVE_FIELDS.filter((field) => shape.hidden.includes(field.id)).map((field) => field.label),
    wider: scopeRank(shape.scope),
  });
});

// ---- Teams ----
people.get('/teams', requirePermission('teams.manage', 'users.manage', 'allocation.view', 'allocation.rules'), async (c) => {
  const [teams, counts] = await Promise.all([
    all('SELECT * FROM teams WHERE org_id = ? ORDER BY name', orgId()),
    all('SELECT team_id, COUNT(*) AS n FROM users WHERE org_id = ? AND active = 1 GROUP BY team_id', orgId()),
  ]);
  const members = new Map(counts.map((row) => [row.team_id as string, Number(row.n)]));
  return c.json(teams.map((team) => ({ id: team.id, name: team.name, parentId: team.parent_team_id, leadId: team.lead_user_id, members: members.get(team.id) ?? 0 })));
});

const TeamInput = z.object({ name: z.string().trim().min(2, 'Give the team a name.').max(80), parentId: z.string().nullable().default(null), leadId: z.string().nullable().default(null) });

async function wouldLoop(teamId: string, parentId: string | null) {
  const teams = await all('SELECT id, parent_team_id FROM teams WHERE org_id = ?', orgId());
  const parent = new Map(teams.map((team) => [team.id as string, team.parent_team_id as string | null]));
  for (let next = parentId, steps = 0; next && steps < 100; next = parent.get(next) ?? null, steps += 1) if (next === teamId) return true;
  return false;
}

people.post('/teams', requirePermission('teams.manage'), async (c) => {
  const body = TeamInput.parse(await c.req.json());
  if (body.parentId && !(await get('SELECT 1 AS x FROM teams WHERE id = ? AND org_id = ?', body.parentId, orgId()))) return c.json({ error: 'That parent team does not exist.' }, 400);
  if (await get('SELECT 1 AS x FROM teams WHERE org_id = ? AND lower(name) = lower(?)', orgId(), body.name)) return c.json({ error: 'There is already a team with that name.' }, 409);
  const id = crypto.randomUUID();
  await run('INSERT INTO teams (id, org_id, name, parent_team_id, lead_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, orgId(), body.name, body.parentId, body.leadId, now());
  if (body.leadId) await run('UPDATE users SET team_id = ? WHERE id = ? AND org_id = ?', id, body.leadId, orgId());
  await audit(actorName(c), 'Created a team', null, body.name, 'team');
  return c.json({ id, name: body.name, parentId: body.parentId, leadId: body.leadId, members: body.leadId ? 1 : 0 }, 201);
});

people.put('/teams/:id', requirePermission('teams.manage'), async (c) => {
  const team = await get('SELECT * FROM teams WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!team) return c.json({ error: 'Team not found.' }, 404);
  const body = TeamInput.parse(await c.req.json());
  if (body.parentId && (await wouldLoop(team.id, body.parentId))) return c.json({ error: 'A team cannot sit under itself or a team below it.' }, 400);
  await run('UPDATE teams SET name = ?, parent_team_id = ?, lead_user_id = ? WHERE id = ?', body.name, body.parentId, body.leadId, team.id);
  if (body.leadId) await run('UPDATE users SET team_id = ? WHERE id = ? AND org_id = ?', team.id, body.leadId, orgId());
  await audit(actorName(c), 'Changed a team', null, body.name, 'team');
  return c.json({ ok: true });
});

people.delete('/teams/:id', requirePermission('teams.manage'), async (c) => {
  const team = await get('SELECT * FROM teams WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!team) return c.json({ error: 'Team not found.' }, 404);
  if (await get('SELECT 1 AS x FROM teams WHERE parent_team_id = ?', team.id)) return c.json({ error: 'Move or delete the teams under it first.' }, 409);
  await run('UPDATE users SET team_id = NULL WHERE team_id = ?', team.id);
  await run('UPDATE claims SET team_id = NULL WHERE team_id = ?', team.id);
  await run('DELETE FROM teams WHERE id = ?', team.id);
  await audit(actorName(c), 'Deleted a team', null, team.name, 'team');
  return c.json({ ok: true });
});
