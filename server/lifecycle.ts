import { later } from './background.ts';
import { checklistFrom, factsFor, stageFrom } from './claims.ts';
import { all, get, platformSetting, run, withOrg, type Row } from './db.ts';
import { compact } from './matching.ts';

/**
 * Brings what is stored about a file up to date: its stage, where it is in its life, what is missing, its counts and
 * how hard it is. Runs whenever a file changes, so lists, queues and dashboards read stored columns instead of working
 * everything out again. Then moves the file on: a file still missing documents gets a request drafted (requests.ts), and a
 * complete one is offered for allocation (allocation.ts).
 *
 *   intake ──> validating ──> ready ──> allocated ──> in_progress ──> handed_over
 *   (being sorted)  (documents missing)   (complete)
 */
export async function syncClaim(claimId: string) {
  const claim = await get('SELECT * FROM claims WHERE id = ?', claimId);
  if (!claim) return;
  return withOrg(claim.org_id, () => syncInOrg(claim));
}

async function syncInOrg(claim: Row) {
  const facts = await factsFor([claim.id], claim.org_id);
  const stage = stageFrom(claim, facts);
  const missing = checklistFrom(claim, facts).filter((item) => item.required && !item.documentIds.length).map((item) => item.label);
  const documents = (facts.docs.get(claim.id) ?? []).length;
  const openFlags = (facts.flags.get(claim.id) ?? []).length;
  const status = statusFor(claim, stage, missing, documents);
  const { complexityOf } = await import('./allocation.ts');
  const complexity = await complexityOf(claim);
  await run(
    `UPDATE claims SET stage = ?, status = ?, missing_json = ?, document_count = ?, open_flags = ?, complexity = ?, reference_norm = ?, subject_norm = ? WHERE id = ?`,
    stage, status, JSON.stringify(missing), documents, openFlags, complexity, compact(claim.policy_number), compact(claim.vehicle_reg), claim.id,
  );

  const { refreshDue } = await import('./sla.ts');
  await refreshDue({ ...claim, status });
  if (status !== claim.status) {
    const { emit, fileEvent } = await import('./webhooks.ts');
    await emit('file.status_changed', { ...fileEvent({ ...claim, status, stage }), from: claim.status });
  }

  const { fulfilRequests, ensureRequest } = await import('./requests.ts');
  if (!missing.length) await fulfilRequests(claim.id);
  else if (status === 'validating' || status === 'allocated' || status === 'in_progress') await ensureRequest(claim.id, missing);
  if (status === 'ready' && claim.status !== 'ready') {
    const { autoAllocate } = await import('./allocation.ts');
    later(withOrg(claim.org_id, () => autoAllocate(claim.id)));
  }
}

function statusFor(claim: Row, stage: string, missing: string[], documents: number): string {
  if (claim.handed_over_at) return 'handed_over';
  if (claim.assigned_to) return claim.status === 'in_progress' ? 'in_progress' : 'allocated';
  if (stage === 'reading') return 'intake';
  // Without a type there is no checklist yet, so it cannot be called complete.
  if (!claim.class_id) return 'intake';
  if (missing.length || stage === 'needs_person' || !documents) return 'validating';
  return 'ready';
}

/** After the upgrade that started storing stages, works every file out once. The migration asks for it with a platform key. */
export async function restageAll() {
  if ((await platformSetting('restage')) !== '1') return;
  for (const row of await all('SELECT id FROM claims')) await syncClaim(row.id);
  await run("DELETE FROM settings WHERE key = 'restage'");
}
