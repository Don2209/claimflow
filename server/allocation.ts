import { actingUserId, all, audit, get, now, orgId, releaseLock, run, setSetting, setting, takeLock, type Row } from './db.ts';
import { industryOf } from './industries.ts';
import { parseMoney } from './insights.ts';

/**
 * Hands complete files to the right person. Only people whose role may receive files, who are active and not away, are
 * considered; then the organisation's rules narrow them (file type to skills, team routing, hard files to senior roles,
 * a cap on open files), and the least loaded is chosen. Load counts open files weighted by how hard they are.
 * Correspondence never adds to anyone's load, because it attaches to a file that is already counted.
 */
export type Complexity = 'low' | 'medium' | 'high';
export type AllocationRules = {
  enabled: boolean;
  strategy: 'least_loaded' | 'round_robin';
  /** No more than this many open files each. 0 means no cap. */
  maxOpen: number;
  /** Give a file type only to people who list it under their skills. People with no skills take any type. */
  useSkills: boolean;
  /** Roles that may take hard files. Empty means anyone. */
  highComplexityRoles: string[];
  /** Send each file type to one team. */
  teamByClass: Record<string, string>;
  /** Files worth this much or more count as medium or hard. */
  valueMedium: number;
  valueHigh: number;
  /** File types that are always hard. */
  hardClasses: string[];
  /** Only allocate files whose required documents have all arrived. */
  requireComplete: boolean;
};
export const DEFAULT_RULES: AllocationRules = {
  enabled: false, strategy: 'least_loaded', maxOpen: 0, useSkills: true, highComplexityRoles: [], teamByClass: {},
  valueMedium: 10_000, valueHigh: 100_000, hardClasses: [], requireComplete: true,
};
export const WEIGHT: Record<string, number> = { low: 1, medium: 2, high: 3 };

export async function allocationRules(): Promise<AllocationRules> {
  return { ...DEFAULT_RULES, ...JSON.parse(await setting('allocation', '{}')) };
}
export const saveAllocationRules = (rules: AllocationRules) => setSetting('allocation', JSON.stringify(rules));

/** How hard a file is, from its value, its warnings, its size and its type. */
export async function complexityOf(claim: Row): Promise<Complexity> {
  const rules = await allocationRules();
  if (claim.class_id && rules.hardClasses.includes(claim.class_id)) return 'high';
  const industry = industryOf(claim);
  let value = 0;
  for (const doc of await all("SELECT fields_json FROM documents WHERE claim_id = ? AND status = 'done'", claim.id)) {
    for (const field of JSON.parse(doc.fields_json)) {
      if (industry.valueKeys.includes(field.key)) value = Math.max(value, parseMoney(field.value)?.value ?? 0);
    }
  }
  const warnings = Number((await get("SELECT COUNT(*) AS n FROM flags WHERE claim_id = ? AND status = 'open' AND severity = 'attention'", claim.id))?.n ?? 0);
  const documents = Number((await get('SELECT COUNT(*) AS n FROM documents WHERE claim_id = ?', claim.id))?.n ?? 0);
  if (value >= rules.valueHigh || warnings >= 3) return 'high';
  if (value >= rules.valueMedium || warnings >= 1 || documents > 12) return 'medium';
  return 'low';
}

type Person = Row & { load: number; open: number; skills: string[]; roleKey: string; permissions: string[] };

/** Everyone who can be given files, with their current load. */
export async function workload(): Promise<Person[]> {
  const people = await all(
    `SELECT u.*, r.key AS role_key, r.name AS role_name, r.permissions_json FROM users u LEFT JOIN roles r ON r.id = u.role_id
     WHERE u.org_id = ? AND u.active = 1 ORDER BY u.name`,
    orgId(),
  );
  const loads = await all(
    "SELECT assigned_to, complexity, COUNT(*) AS n FROM claims WHERE org_id = ? AND status IN ('allocated','in_progress') AND assigned_to IS NOT NULL GROUP BY assigned_to, complexity",
    orgId(),
  );
  return people
    .map((person) => {
      const mine = loads.filter((row) => row.assigned_to === person.id);
      return {
        ...person,
        roleKey: person.role_key ?? '',
        permissions: person.role_key === 'owner' ? ['files.receive'] : (JSON.parse(person.permissions_json ?? '[]') as string[]),
        skills: JSON.parse(person.skills_json || '[]') as string[],
        open: mine.reduce((sum, row) => sum + Number(row.n), 0),
        load: mine.reduce((sum, row) => sum + Number(row.n) * (WEIGHT[row.complexity] ?? 1), 0),
      };
    })
    .filter((person) => person.permissions.includes('files.receive'));
}

async function teamTree(root: string): Promise<Set<string>> {
  const teams = await all('SELECT id, parent_team_id FROM teams WHERE org_id = ?', orgId());
  const out = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const team of teams) {
      if (team.parent_team_id && out.has(team.parent_team_id) && !out.has(team.id)) {
        out.add(team.id);
        grew = true;
      }
    }
  }
  return out;
}

/** Who should get this file, and why. Null with a reason when nobody fits. */
export async function chooseFor(claim: Row, rules: AllocationRules): Promise<{ person: Person | null; reason: string }> {
  let people = (await workload()).filter((person) => person.available && person.roleKey !== 'owner');
  if (!people.length) return { person: null, reason: 'Nobody who can receive files is available.' };
  const reasons: string[] = [];
  const team = claim.class_id ? rules.teamByClass[claim.class_id] : undefined;
  if (team) {
    const tree = await teamTree(team);
    people = people.filter((person) => person.team_id && tree.has(person.team_id));
    reasons.push('routed to its team');
  }
  if (rules.useSkills && claim.class_id) {
    const skilled = people.filter((person) => person.skills.includes(claim.class_id));
    const generalists = people.filter((person) => !person.skills.length);
    people = skilled.length ? skilled : generalists;
    if (skilled.length) reasons.push('specialises in this type');
  }
  if (claim.complexity === 'high' && rules.highComplexityRoles.length) {
    people = people.filter((person) => rules.highComplexityRoles.includes(person.role_id));
    reasons.push('senior enough for a hard file');
  }
  if (rules.maxOpen) people = people.filter((person) => person.open < rules.maxOpen);
  if (!people.length) return { person: null, reason: 'Nobody fits the allocation rules right now.' };
  const byLoad = (a: Person, b: Person) => a.load / (a.capacity || 1) - b.load / (b.capacity || 1) || String(a.last_assigned_at ?? '').localeCompare(String(b.last_assigned_at ?? ''));
  const byTurn = (a: Person, b: Person) => String(a.last_assigned_at ?? '').localeCompare(String(b.last_assigned_at ?? ''));
  const [person] = [...people].sort(rules.strategy === 'round_robin' ? byTurn : byLoad);
  reasons.push(rules.strategy === 'round_robin' ? 'next in turn' : `lightest load (${person.load} points)`);
  return { person, reason: reasons.join(', ') };
}

/** Gives a file to someone, or takes it back with `userId` null. Returns false when someone else got there first. */
export async function assign(claimId: string, userId: string | null, reason: string, actor: string, expectUnassigned = false): Promise<boolean> {
  const claim = await get('SELECT * FROM claims WHERE id = ? AND org_id = ?', claimId, orgId());
  if (!claim) return false;
  const person = userId ? await get('SELECT * FROM users WHERE id = ? AND org_id = ? AND active = 1', userId, orgId()) : undefined;
  if (userId && !person) return false;
  const result = await run(
    `UPDATE claims SET assigned_to = ?, assigned_at = ?, assignment_reason = ?, team_id = COALESCE(?, team_id), status = ?, updated_at = ?
     WHERE id = ?${expectUnassigned ? ' AND assigned_to IS NULL' : ''}`,
    userId, userId ? now() : null, reason, person?.team_id ?? null, userId ? 'allocated' : claim.status, now(), claimId,
  );
  if (!result.changes) return false;
  if (userId) await run('UPDATE users SET last_assigned_at = ? WHERE id = ?', now(), userId);
  const { words } = industryOf(claim);
  await audit(actor, userId ? (claim.assigned_to ? `Reallocated ${words.file}` : `Allocated ${words.file}`) : `Took ${words.file} back for allocation`, claim.ref,
    userId ? `To ${person!.name}${reason ? `: ${reason}` : ''}` : reason, 'allocation');
  const { syncClaim } = await import('./lifecycle.ts');
  await syncClaim(claimId);
  if (userId) {
    const { notify } = await import('./notify.ts');
    await notify([userId], { kind: 'assigned', title: `${claim.ref} is now yours`, body: `${claim.assigned_to ? 'Moved to you' : 'Allocated to you'} by ${actor}${reason ? `: ${reason}` : '.'}`, claimId }, actingUserId());
  }
  const { emit, fileEvent } = await import('./webhooks.ts');
  await emit('file.allocated', { ...fileEvent({ ...claim, assigned_to: userId }), assignedName: person?.name ?? null, reason, by: actor });
  return true;
}

/** Allocates one complete file if the rules are on. One copy of the app allocates at a time, so loads stay right. */
export async function autoAllocate(claimId: string) {
  const rules = await allocationRules();
  if (!rules.enabled) return;
  const lock = `allocate:${orgId()}`;
  if (!(await takeLock(lock, 30_000))) return; // The scheduler picks it up on its next round.
  try {
    const claim = await get("SELECT * FROM claims WHERE id = ? AND assigned_to IS NULL AND handed_over_at IS NULL", claimId);
    if (!claim || (rules.requireComplete && claim.status !== 'ready')) return;
    const { person, reason } = await chooseFor(claim, rules);
    if (person) await assign(claim.id, person.id, reason, 'ClaimsFlow allocation', true);
  } finally {
    await releaseLock(lock);
  }
}

/** Files that are ready but still waiting, for example because nobody was free. Run by the scheduler. */
export async function allocateWaiting() {
  const rules = await allocationRules();
  if (!rules.enabled) return;
  const waiting = await all("SELECT id FROM claims WHERE org_id = ? AND status = 'ready' AND assigned_to IS NULL ORDER BY created_at LIMIT 50", orgId());
  for (const row of waiting) await autoAllocate(row.id);
}
