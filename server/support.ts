import type { Access } from './access.ts';
import { audit, get, now, run, withOrg, type Row } from './db.ts';
import { PERMISSIONS, type Permission } from './permissions.ts';

/**
 * Support access. A client's Owner lets ClaimsFlow support into their account for a set time, to look only or to act.
 * The platform administrator then enters it; every step lands in the client's own audit trail and the platform's, and
 * the client can end it at any moment. Walls still apply: support never sees a walled client.
 */
export type SupportLevel = 'view' | 'full';
export const SUPPORT_HOURS = [1, 4, 24, 72] as const;
const VIEW: Permission[] = ['files.view', 'reports.view', 'audit.view', 'allocation.view'];

export const activeGrant = (orgId: string) =>
  get('SELECT * FROM support_grants WHERE org_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1', orgId, now());

export const grantView = (row: Row | undefined) => (row ? {
  id: row.id as string, level: row.level as SupportLevel, reason: row.reason as string, grantedBy: row.granted_by as string, expiresAt: row.expires_at as string, createdAt: row.created_at as string,
} : null);

export async function grantSupport(orgId: string, level: SupportLevel, hours: number, reason: string, by: Row) {
  await run('UPDATE support_grants SET revoked_at = ? WHERE org_id = ? AND revoked_at IS NULL', now(), orgId);
  const id = crypto.randomUUID();
  const expires = new Date(Date.now() + hours * 3600_000).toISOString();
  await run('INSERT INTO support_grants (id, org_id, level, reason, granted_by, granted_by_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId, level, reason, by.name, by.id, expires, now());
  await audit(by.name, 'Let ClaimsFlow support in', null, `${level === 'full' ? 'To look and act' : 'To look only'}, for ${hours} hour${hours === 1 ? '' : 's'}${reason ? `: ${reason}` : ''}`, 'support');
  return grantView((await get('SELECT * FROM support_grants WHERE id = ?', id))!);
}

export async function revokeSupport(orgId: string, by: string) {
  const grant = await activeGrant(orgId);
  if (!grant) return false;
  await run('UPDATE support_grants SET revoked_at = ? WHERE id = ?', now(), grant.id);
  // Anyone inside leaves at once.
  await run('UPDATE sessions SET support_org = NULL, support_grant = NULL WHERE support_grant = ?', grant.id);
  await audit(by, 'Ended ClaimsFlow support access', null, '', 'support');
  return true;
}

/** What support may do inside the client's account: look only, or everything an Owner can, except managing people and roles. */
export function supportAccess(user: Row, orgId: string, level: SupportLevel): Access {
  const full = PERMISSIONS.filter((p) => !['users.manage', 'roles.manage', 'walls.manage', 'integrations.manage'].includes(p));
  return {
    user, orgId, roleId: null, roleKey: 'support', roleName: level === 'full' ? 'ClaimsFlow support' : 'ClaimsFlow support (looking only)',
    isOwner: false, permissions: new Set(level === 'full' ? full : VIEW), scope: 'all', classes: [], hidden: new Set(), teamIds: [], approvalLimit: 0,
  };
}

export async function enterSupport(sessionId: string, orgId: string, admin: Row) {
  const grant = await activeGrant(orgId);
  if (!grant) return null;
  await run('UPDATE sessions SET support_org = ?, support_grant = ? WHERE id = ?', orgId, grant.id, sessionId);
  await withOrg(orgId, () => audit(`${admin.name} (ClaimsFlow support)`, 'Support entered the account', null, grant.level === 'full' ? 'To look and act' : 'To look only', 'support'));
  await audit(admin.name, 'Entered a client account as support', null, orgId, 'support');
  return grantView(grant);
}

export async function leaveSupport(sessionId: string, orgId: string, admin: Row) {
  await run('UPDATE sessions SET support_org = NULL, support_grant = NULL WHERE id = ?', sessionId);
  await withOrg(orgId, () => audit(`${admin.name} (ClaimsFlow support)`, 'Support left the account', null, '', 'support'));
}
