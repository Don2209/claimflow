import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import { accessFor, can, scopeWhere, type Access } from './access.ts';
import { userForSession } from './auth.ts';
import { audit, get, now, run, withOrg, type Row } from './db.ts';
import { supportAccess, type SupportLevel } from './support.ts';
import type { Permission } from './permissions.ts';

export type Env = { Variables: { user: Row; access: Access } };
export const COOKIE = 'claimsflow_session';

/** Signs the person in for this request, works out what they may do, and runs the rest inside their organisation. */
export const requireUser = async (c: Context<Env>, next: Next) => {
  const user = await userForSession(getCookie(c, COOKIE));
  if (!user) return c.json({ error: 'Sign in to continue.' }, 401);
  if (user.support_org && user.platform_admin) {
    const grant = await get('SELECT * FROM support_grants WHERE id = ? AND org_id = ? AND revoked_at IS NULL AND expires_at > ?', user.support_grant, user.support_org, now());
    if (grant) return asSupport(c, next, user, grant);
    // The client ended it, or it ran out: back to the platform.
    await run('UPDATE sessions SET support_org = NULL, support_grant = NULL WHERE id = ?', user.session_id);
  }
  c.set('user', user);
  c.set('access', await accessFor(user));
  await withOrg(user.org_id, () => next(), user.id);
};

/** The platform administrator inside a client's account, with that client's permission. */
async function asSupport(c: Context<Env>, next: Next, admin: Row, grant: Row) {
  const level = grant.level as SupportLevel;
  const path = c.req.path;
  const leaving = path === '/api/support/leave' || path === '/api/logout';
  if (level === 'view' && c.req.method !== 'GET' && !leaving) return c.json({ error: 'Support is looking only here. The client can allow more under Settings.' }, 403);
  const acting = {
    ...admin, org_id: grant.org_id, name: `${admin.name} (ClaimsFlow support)`, role_id: null, team_id: null,
    support: { level, expiresAt: grant.expires_at as string, home: admin.org_id as string },
  };
  c.set('user', acting);
  c.set('access', supportAccess(acting, grant.org_id, level));
  await withOrg(grant.org_id, async () => {
    await next();
    // Every change support makes is written to the client's own audit trail.
    if (c.req.method !== 'GET' && !leaving && c.res.status < 400) await audit(acting.name, 'Support made a change', null, `${c.req.method} ${path}`, 'support');
  }, admin.id);
}

export const NOT_ALLOWED = 'You do not have permission to do this. Ask a manager if you need it.';

export const requirePermission = (...permissions: Permission[]) => async (c: Context<Env>, next: Next) => {
  const access = c.get('access');
  if (!permissions.some((permission) => can(access, permission))) return c.json({ error: NOT_ALLOWED }, 403);
  await next();
};

export const requirePlatformAdmin = async (c: Context<Env>, next: Next) => {
  if (!c.get('user').platform_admin) return c.json({ error: 'Only the platform administrator can do this.' }, 403);
  await next();
};

/** A file this person may see, or nothing. Files outside their view are treated as not existing, so nothing leaks. */
export async function visibleClaim(c: Context<Env>, id: string | undefined): Promise<Row | undefined> {
  if (!id) return undefined;
  const where = scopeWhere(c.get('access'));
  return get(`SELECT c.* FROM claims c WHERE c.id = ? AND ${where.sql}`, id, ...where.args);
}

export async function visibleDocument(c: Context<Env>, id: string | undefined): Promise<Row | undefined> {
  if (!id) return undefined;
  const where = scopeWhere(c.get('access'));
  return get(`SELECT d.*, c.ref FROM documents d JOIN claims c ON c.id = d.claim_id WHERE d.id = ? AND ${where.sql}`, id, ...where.args);
}

export const actorName = (c: Context<Env>) => c.get('user').name as string;
