import { all, audit, get, now, orgId, run, setSetting, setting, type Row } from './db.ts';
import { notify, peopleWith, teamLeadFor } from './notify.ts';

/**
 * Turnaround targets. Each file gets a due time when it opens: its type's target, or the organisation's default,
 * counted in working days (Monday to Friday) or in calendar hours. When most of the time is used the person holding
 * it is reminded; when it runs out they, their team leader and the people who allocate are told, once, and the file
 * is marked overdue everywhere it is listed. Handing a file over stops its clock.
 */
export type Deadlines = {
  enabled: boolean;
  /** Target for any file type without its own, in hours. */
  defaultHours: number;
  /** Targets per file type (class id), in hours. */
  byClass: Record<string, number>;
  /** Count only Monday to Friday. */
  workingDaysOnly: boolean;
  /** Remind the holder when this share of the time is used. */
  warnAt: number;
};
export const DEFAULT_DEADLINES: Deadlines = { enabled: false, defaultHours: 120, byClass: {}, workingDaysOnly: true, warnAt: 0.75 };

export async function deadlineSettings(): Promise<Deadlines> {
  return { ...DEFAULT_DEADLINES, ...JSON.parse(await setting('deadlines', '{}')) };
}
export const saveDeadlineSettings = (value: Deadlines) => setSetting('deadlines', JSON.stringify(value));

/** Adds hours to a moment, skipping Saturdays and Sundays when asked. */
export function addHours(from: Date, hours: number, workingDaysOnly: boolean): Date {
  if (!workingDaysOnly) return new Date(from.getTime() + hours * 3_600_000);
  const out = new Date(from);
  let left = hours * 60;
  // Start a weekend file on Monday morning.
  while (out.getUTCDay() === 0 || out.getUTCDay() === 6) { out.setUTCDate(out.getUTCDate() + 1); out.setUTCHours(0, 0, 0, 0); }
  while (left > 0) {
    const step = Math.min(left, 60);
    out.setTime(out.getTime() + step * 60_000);
    left -= step;
    while (out.getUTCDay() === 0 || out.getUTCDay() === 6) out.setTime(out.getTime() + 24 * 3_600_000);
  }
  return out;
}

export function dueFor(claim: Row, rules: Deadlines): string | null {
  if (!rules.enabled) return null;
  const hours = (claim.class_id && rules.byClass[claim.class_id]) || rules.defaultHours;
  if (!hours) return null;
  return addHours(new Date(claim.created_at), hours, rules.workingDaysOnly).toISOString();
}

/** Keeps a file's due time in line with its type and the rules. Called from syncClaim. */
export async function refreshDue(claim: Row) {
  if (claim.handed_over_at || claim.escalated_at) return;
  const due = dueFor(claim, await deadlineSettings());
  if (due !== (claim.due_at ?? null)) await run('UPDATE claims SET due_at = ? WHERE id = ?', due, claim.id);
}

/** Reminders and escalations that are due in this organisation. Run by the minute tick. */
export async function checkDeadlines() {
  const rules = await deadlineSettings();
  if (!rules.enabled) return;
  const stamp = now();
  const open = "status <> 'handed_over' AND due_at IS NOT NULL";
  for (const claim of await all(`SELECT * FROM claims WHERE org_id = ? AND ${open} AND escalated_at IS NULL AND due_at <= ? LIMIT 200`, orgId(), stamp)) {
    const taken = await run('UPDATE claims SET escalated_at = ? WHERE id = ? AND escalated_at IS NULL', stamp, claim.id);
    if (!taken.changes) continue;
    const lead = await teamLeadFor(claim);
    const allocators = await peopleWith('allocation.assign', "AND r.key <> 'owner'");
    const holder = claim.assigned_to ? (await get('SELECT name FROM users WHERE id = ?', claim.assigned_to))?.name : null;
    await notify([claim.assigned_to], { kind: 'overdue', title: `${claim.ref} is overdue`, body: 'Its turnaround target has passed. Your team leader has been told.', claimId: claim.id });
    await notify([lead, ...allocators], {
      kind: 'escalated', title: `${claim.ref} is overdue${holder ? ` with ${holder}` : ', and nobody has it'}`,
      body: 'Its turnaround target has passed. Consider moving it or helping.', claimId: claim.id,
    }, claim.assigned_to);
    await audit('ClaimsFlow', 'Escalated an overdue file', claim.ref, holder ? `Held by ${holder}` : 'Not allocated', 'file');
  }
  // Reminders when most of the time is gone.
  for (const claim of await all(`SELECT * FROM claims WHERE org_id = ? AND ${open} AND assigned_to IS NOT NULL AND warned_at IS NULL AND escalated_at IS NULL LIMIT 500`, orgId())) {
    const start = new Date(claim.created_at).getTime();
    const end = new Date(claim.due_at).getTime();
    if (Date.now() < start + (end - start) * rules.warnAt) continue;
    const taken = await run('UPDATE claims SET warned_at = ? WHERE id = ? AND warned_at IS NULL', stamp, claim.id);
    if (taken.changes) await notify([claim.assigned_to], { kind: 'due_soon', title: `${claim.ref} is due ${new Date(claim.due_at).toUTCString().slice(0, 22)}`, claimId: claim.id });
  }
  // Tasks that are due.
  for (const task of await all("SELECT t.*, c.ref FROM tasks t JOIN claims c ON c.id = t.claim_id WHERE t.org_id = ? AND t.done_at IS NULL AND t.reminded_at IS NULL AND t.due_at IS NOT NULL AND t.due_at <= ? LIMIT 200", orgId(), stamp)) {
    const taken = await run('UPDATE tasks SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL', stamp, task.id);
    if (taken.changes) await notify([task.assignee_id], { kind: 'task', title: `Task due on ${task.ref}: ${task.title}`, claimId: task.claim_id });
  }
}

/** What the screens show next to a file: on time, due soon, or overdue. */
export function deadlineState(claim: Row): 'none' | 'ok' | 'soon' | 'overdue' {
  if (!claim.due_at || claim.handed_over_at || claim.status === 'handed_over') return 'none';
  const left = new Date(claim.due_at).getTime() - Date.now();
  if (left <= 0) return 'overdue';
  return left < 24 * 3_600_000 ? 'soon' : 'ok';
}
