import type { Access } from './access.ts';
import { all, audit, get, now, orgId, run, type Row } from './db.ts';
import { notify, peopleWith } from './notify.ts';
import { emit } from './webhooks.ts';

/**
 * Decisions on a file (accept, accept in part, decline, refer) with authority limits. Each user type has an approval
 * limit: a decision for an amount within the maker's limit stands at once; above it, it waits for someone else whose
 * limit covers it. Nobody approves their own decision, so large amounts always pass four eyes.
 */
export const OUTCOMES = { approve: 'Accept', partial: 'Accept in part', decline: 'Decline', refer: 'Refer elsewhere' } as const;
export type Outcome = keyof typeof OUTCOMES;
export class DecisionProblem extends Error {}

export const decisionView = (row: Row) => ({
  id: row.id as string, claimId: row.claim_id as string, outcome: row.outcome as Outcome, outcomeLabel: OUTCOMES[row.outcome as Outcome] ?? row.outcome,
  amount: Number(row.amount), note: row.note as string, status: row.status as 'pending' | 'approved' | 'rejected' | 'withdrawn',
  requestedBy: row.requested_by as string, requestedById: row.requested_by_id as string | null, decidedBy: row.decided_by as string | null,
  decidedNote: row.decided_note as string, decidedAt: row.decided_at as string | null, createdAt: row.created_at as string,
  ref: (row.ref as string | undefined) ?? undefined,
});

const within = (limit: number | null, amount: number) => limit === null || amount <= limit;

export async function makeDecision(claim: Row, access: Access, input: { outcome: Outcome; amount: number; note: string }, actor: string) {
  if (await get("SELECT 1 AS x FROM decisions WHERE claim_id = ? AND status = 'pending'", claim.id)) {
    throw new DecisionProblem('A decision on this file is already waiting for approval. Approve, reject or withdraw it first.');
  }
  // A decline pays nothing, so it never needs a higher authority.
  const amount = input.outcome === 'decline' || input.outcome === 'refer' ? 0 : input.amount;
  const stands = within(access.approvalLimit, amount);
  const id = crypto.randomUUID();
  const stamp = now();
  await run(
    `INSERT INTO decisions (id, org_id, claim_id, outcome, amount, note, status, requested_by_id, requested_by, decided_by_id, decided_by, decided_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, orgId(), claim.id, input.outcome, amount, input.note, stands ? 'approved' : 'pending', access.user.id, actor,
    stands ? access.user.id : null, stands ? actor : null, stands ? stamp : null, stamp,
  );
  const label = `${OUTCOMES[input.outcome]}${amount ? `, ${amount.toLocaleString('en')}` : ''}`;
  if (stands) {
    await audit(actor, 'Recorded a decision', claim.ref, label, 'file');
    await emit('decision.made', { fileId: claim.id, ref: claim.ref, outcome: input.outcome, amount, status: 'approved', by: actor });
  } else {
    const approvers = await approversFor(amount, access.user.id, claim.id);
    await audit(actor, 'Asked for approval of a decision', claim.ref, `${label}, above their limit of ${access.approvalLimit?.toLocaleString('en')}`, 'file');
    await notify(approvers, { kind: 'approval', title: `${claim.ref}: ${label} needs your approval`, body: `${actor} recorded it. It is above their limit.${input.note ? `\n\n${input.note}` : ''}`, claimId: claim.id });
    if (!approvers.length) return { ...decisionView((await get('SELECT * FROM decisions WHERE id = ?', id))!), warning: 'Nobody in the organisation has a limit high enough to approve this. An Owner can.' };
  }
  return decisionView((await get('SELECT * FROM decisions WHERE id = ?', id))!);
}

/** People who may approve this amount on this file: they hold decisions.approve, their limit covers it, and they can see the file. */
export async function approversFor(amount: number, exceptUserId: string, claimId: string) {
  const ids = await peopleWith('decisions.approve');
  if (!ids.length) return [];
  const rows = await all(
    `SELECT u.id, r.key, r.approval_limit FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id IN (${ids.map(() => '?').join(',')})`, ...ids,
  );
  const { accessFor, canSeeClaim } = await import('./access.ts');
  const out: string[] = [];
  for (const row of rows) {
    if (row.id === exceptUserId || !(row.key === 'owner' || within(row.approval_limit == null ? null : Number(row.approval_limit), amount))) continue;
    const person = await get('SELECT * FROM users WHERE id = ?', row.id);
    if (person && (await canSeeClaim(await accessFor(person), claimId))) out.push(row.id as string);
  }
  return out;
}

export async function settleDecision(decisionId: string, access: Access, approve: boolean, note: string, actor: string) {
  const decision = await get("SELECT d.*, c.ref FROM decisions d JOIN claims c ON c.id = d.claim_id WHERE d.id = ? AND d.org_id = ?", decisionId, orgId());
  if (!decision) throw new DecisionProblem('Decision not found.');
  if (decision.status !== 'pending') throw new DecisionProblem('This decision has already been settled.');
  if (decision.requested_by_id === access.user.id) throw new DecisionProblem('Someone else must approve a decision you made.');
  if (approve && !within(access.approvalLimit, Number(decision.amount))) throw new DecisionProblem(`This is above your approval limit of ${access.approvalLimit?.toLocaleString('en')}.`);
  const taken = await run("UPDATE decisions SET status = ?, decided_by_id = ?, decided_by = ?, decided_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'",
    approve ? 'approved' : 'rejected', access.user.id, actor, note, now(), decision.id);
  if (!taken.changes) throw new DecisionProblem('Someone settled it a moment ago.');
  const label = `${OUTCOMES[decision.outcome as Outcome]}${Number(decision.amount) ? `, ${Number(decision.amount).toLocaleString('en')}` : ''}`;
  await audit(actor, approve ? 'Approved a decision' : 'Rejected a decision', decision.ref, `${label}${note ? `: ${note}` : ''}`, 'file');
  await notify([decision.requested_by_id], { kind: 'decided', title: `${decision.ref}: your decision was ${approve ? 'approved' : 'rejected'} by ${actor}`, body: note, claimId: decision.claim_id });
  if (approve) await emit('decision.made', { fileId: decision.claim_id, ref: decision.ref, outcome: decision.outcome, amount: Number(decision.amount), status: 'approved', by: actor });
  return decisionView((await get('SELECT * FROM decisions WHERE id = ?', decision.id))!);
}

export async function withdrawDecision(decisionId: string, access: Access, actor: string) {
  const decision = await get("SELECT d.*, c.ref FROM decisions d JOIN claims c ON c.id = d.claim_id WHERE d.id = ? AND d.org_id = ?", decisionId, orgId());
  if (!decision || decision.status !== 'pending') throw new DecisionProblem('Only a decision waiting for approval can be withdrawn.');
  if (decision.requested_by_id !== access.user.id && !access.permissions.has('decisions.approve')) throw new DecisionProblem('Only the person who made it can withdraw it.');
  await run("UPDATE decisions SET status = 'withdrawn', decided_at = ? WHERE id = ?", now(), decision.id);
  await audit(actor, 'Withdrew a decision', decision.ref, '', 'file');
}
