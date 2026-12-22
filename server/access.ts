import { all, get, type Row } from './db.ts';
import { PERMISSIONS, SENSITIVE_FIELDS, scopeRank, type Permission, type Scope, type SensitiveField } from './permissions.ts';

/** What one signed-in person may do and see, worked out once per request. */
export type Access = {
  user: Row;
  orgId: string;
  roleId: string | null;
  roleKey: string;
  roleName: string;
  isOwner: boolean;
  permissions: Set<Permission>;
  scope: Scope;
  /** File types this person is limited to. Empty means every type. */
  classes: string[];
  hidden: Set<SensitiveField>;
  /** Their team and every team under it. */
  teamIds: string[];
  /** The largest amount they may decide alone. Null means no limit. */
  approvalLimit: number | null;
};

const parse = <T>(text: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(text ?? '')) as T;
  } catch {
    return fallback;
  }
};

/** Every team below the given ones, including them. Teams are few, so they are walked in memory. */
export async function teamSubtree(orgId: string, roots: string[]): Promise<string[]> {
  if (!roots.length) return [];
  const teams = await all('SELECT id, parent_team_id FROM teams WHERE org_id = ?', orgId);
  const out = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const team of teams) {
      if (team.parent_team_id && out.has(team.parent_team_id) && !out.has(team.id)) {
        out.add(team.id);
        grew = true;
      }
    }
  }
  return [...out];
}

export async function accessFor(user: Row): Promise<Access> {
  const role = user.role_id ? await get('SELECT * FROM roles WHERE id = ? AND org_id = ?', user.role_id, user.org_id) : undefined;
  const isOwner = role?.key === 'owner';
  const permissions = new Set<Permission>(isOwner ? PERMISSIONS : parse<string[]>(role?.permissions_json, []).filter((p): p is Permission => (PERMISSIONS as string[]).includes(p)));
  return {
    user,
    orgId: user.org_id,
    roleId: role?.id ?? null,
    roleKey: role?.key ?? '',
    roleName: role?.name ?? 'No role',
    isOwner,
    permissions,
    scope: isOwner ? 'all' : ((role?.scope as Scope) ?? 'own'),
    classes: isOwner ? [] : parse<string[]>(role?.classes_json, []),
    hidden: new Set(isOwner ? [] : parse<SensitiveField[]>(role?.hidden_fields_json, [])),
    teamIds: await teamSubtree(user.org_id, user.team_id ? [user.team_id] : []),
    approvalLimit: isOwner || role?.approval_limit == null ? null : Number(role.approval_limit),
  };
}

export const can = (access: Access, permission: Permission) => access.permissions.has(permission);

/**
 * The one condition every query about files goes through, so lists, counts, search, exports and single files all
 * agree on what someone may see. `alias` is the claims table's name in the query.
 */
export function scopeWhere(access: Access, alias = 'c'): { sql: string; args: unknown[] } {
  const parts = [`${alias}.org_id = ?`];
  const args: unknown[] = [access.orgId];
  const me = access.user.id;
  // Work nobody has picked up yet is visible to whoever sorts or allocates it.
  const seesUnrouted = can(access, 'intake.triage') || can(access, 'allocation.assign');
  if (access.scope === 'own') {
    parts.push(`(${alias}.assigned_to = ? OR ${alias}.created_by_id = ?)`);
    args.push(me, me);
  } else if (access.scope === 'team') {
    const teams = access.teamIds;
    const inTeam = teams.length ? `${alias}.team_id IN (${teams.map(() => '?').join(',')}) OR ${alias}.assigned_to IN (SELECT id FROM users WHERE team_id IN (${teams.map(() => '?').join(',')}))` : '0';
    parts.push(`(${inTeam} OR ${alias}.assigned_to = ? OR ${alias}.created_by_id = ?${seesUnrouted ? ` OR (${alias}.team_id IS NULL AND ${alias}.assigned_to IS NULL)` : ''})`);
    args.push(...teams, ...teams, me, me);
  }
  // Walls: a client's files are seen only by the people named on its wall, whatever their role.
  parts.push(`NOT EXISTS (SELECT 1 FROM walls w WHERE w.org_id = ${alias}.org_id AND w.client_key = lower(trim(${alias}.claimant_name))
    AND NOT EXISTS (SELECT 1 FROM json_each(w.members_json) m WHERE m.value = ?))`);
  args.push(me);
  if (access.classes.length) {
    parts.push(`(${alias}.class_id IN (${access.classes.map(() => '?').join(',')})${seesUnrouted ? ` OR ${alias}.class_id IS NULL` : ''})`);
    args.push(...access.classes);
  }
  return { sql: parts.join(' AND '), args };
}

/** Whether this person may see this one file. */
export async function canSeeClaim(access: Access, claimId: string): Promise<boolean> {
  const where = scopeWhere(access);
  return Boolean(await get(`SELECT 1 AS x FROM claims c WHERE c.id = ? AND ${where.sql}`, claimId, ...where.args));
}

// ---- Keeping sensitive details out of what is sent. ----
export const HIDDEN = 'Hidden';
const sensitiveKey = (hidden: Set<SensitiveField>, key: string) => SENSITIVE_FIELDS.some((field) => hidden.has(field.id) && field.keys.test(key));

/** Removes details this person may not see from a full file, as claimDetail returns it. */
export function maskDetail<T extends Record<string, any>>(access: Access, detail: T): T {
  const hidden = access.hidden;
  if (!hidden.size) return detail;
  const out: Record<string, any> = structuredClone(detail);
  if (hidden.has('contact')) Object.assign(out, { contactEmail: out.contactEmail ? HIDDEN : '', contactPhone: out.contactPhone ? HIDDEN : '' });
  for (const doc of out.documents ?? []) {
    for (const field of doc.fields ?? []) {
      if (sensitiveKey(hidden, field.key)) Object.assign(field, { value: HIDDEN, quote: '', hidden: true });
    }
    if (hidden.has('money')) doc.lineItems = (doc.lineItems ?? []).map((item: Row) => ({ ...item, amount: HIDDEN }));
  }
  if (hidden.has('money')) {
    if (out.summary) out.summary = { ...out.summary, amounts: (out.summary.amounts ?? []).map((amount: Row) => ({ ...amount, value: HIDDEN })), quote_rows: [] };
    if (out.insights) {
      out.insights.value = { text: HIDDEN, source: '' };
      if (out.insights.sumInsured) out.insights.sumInsured = { text: HIDDEN, over: false };
      out.insights.comparison = { quotes: [], rows: [], suggestion: null, noSuggestion: 'Amounts are hidden for your role.' };
    }
  }
  if (out.custom && Array.isArray(out.customFields)) {
    for (const field of out.customFields as { key: string; sensitive: string }[]) {
      if (field.sensitive && hidden.has(field.sensitive as SensitiveField) && out.custom[field.key]) out.custom[field.key] = HIDDEN;
    }
  }
  out.hiddenFields = [...hidden];
  return out as T;
}

/** The same for rows in a list or an export. */
export function maskRow<T extends Record<string, any>>(access: Access, row: T): T {
  const out: Record<string, any> = { ...row };
  if (out.customKinds) {
    out.custom = { ...out.custom };
    for (const [key, kind] of Object.entries(out.customKinds as Record<string, string>)) {
      if (kind && access.hidden.has(kind as SensitiveField) && out.custom[key]) out.custom[key] = HIDDEN;
    }
    delete out.customKinds;
  }
  if (!access.hidden.size) return out as T;
  if (access.hidden.has('contact') && 'contactEmail' in out) out.contactEmail = HIDDEN;
  if (access.hidden.has('identity') && sensitiveKey(access.hidden, 'id_number') && 'idNumber' in out) out.idNumber = HIDDEN;
  return out as T;
}
export const fieldHidden = (access: Access, key: string) => sensitiveKey(access.hidden, key);

// ---- The manager hierarchy. ----

/** Whether `access` may manage `target`: owners and organisation-wide managers manage everyone, others only those below them. */
export async function canManageUser(access: Access, target: Row): Promise<boolean> {
  if (target.org_id !== access.orgId || target.id === access.user.id) return false;
  if (!can(access, 'users.manage')) return false;
  const targetRole = target.role_id ? await get('SELECT key FROM roles WHERE id = ?', target.role_id) : undefined;
  if (targetRole?.key === 'owner' && !access.isOwner) return false;
  if (access.isOwner || access.scope === 'all') return true;
  if (target.team_id && access.teamIds.includes(target.team_id)) return true;
  // Up the reporting line from the target: is this person above them?
  const people = await all('SELECT id, manager_id FROM users WHERE org_id = ?', access.orgId);
  const above = new Map(people.map((person) => [person.id as string, person.manager_id as string | null]));
  const seen = new Set<string>();
  for (let next = above.get(target.id); next && !seen.has(next); next = above.get(next)) {
    if (next === access.user.id) return true;
    seen.add(next);
  }
  return false;
}

/**
 * Whether `access` may give a role to someone, or create or change it: nobody hands out more than they have.
 * Returns the reason when not.
 */
export function cannotGrant(access: Access, role: { key?: string; permissions: string[]; scope: string; classes: string[]; hidden: string[]; limit?: number | null }): string {
  if (access.isOwner) return '';
  if (role.key === 'owner') return 'Only an Owner can make someone an Owner.';
  const extra = role.permissions.filter((permission) => !access.permissions.has(permission as Permission));
  if (extra.length) return `You cannot give permissions you do not have yourself (${extra.join(', ')}).`;
  if (scopeRank(role.scope) > scopeRank(access.scope)) return 'You cannot give a wider view of files than your own.';
  if (access.classes.length && (!role.classes.length || role.classes.some((id) => !access.classes.includes(id)))) return 'You cannot give access to file types you cannot see yourself.';
  const revealed = [...access.hidden].filter((field) => !role.hidden.includes(field));
  if (revealed.length) return 'You cannot let someone see details that are hidden from you.';
  if (role.permissions.some((p) => p === 'decisions.make' || p === 'decisions.approve') && access.approvalLimit !== null && (role.limit == null || role.limit > access.approvalLimit)) {
    return `You cannot give an approval limit above your own (${access.approvalLimit}).`;
  }
  return '';
}

export const roleShape = (row: Row) => ({
  key: row.key as string,
  permissions: parse<string[]>(row.permissions_json, []),
  scope: row.scope as string,
  classes: parse<string[]>(row.classes_json, []),
  hidden: parse<string[]>(row.hidden_fields_json, []),
  limit: row.approval_limit == null ? null : Number(row.approval_limit),
});
