import type { Access } from './access.ts';
import { portalLink } from './claims.ts';
import { clientWorked, commercialSettings, packFor, relationship, work, type OfferBody, type Worked } from './commercial.ts';
import { all, audit, get, now, orgId, run, type Row } from './db.ts';
import { industryOf } from './industries.ts';
import { notify, peopleWith, sendSystemEmail } from './notify.ts';
import { emit } from './webhooks.ts';

/**
 * Offers and their negotiation. Each offer is one round. A round is drafted, checked against the guardrails, approved
 * by a second person when it falls outside them, then sent to the client, who accepts, declines or counters through
 * their private link. A counter is answered with a new round. Every step is kept, so the trail shows who offered,
 * who cleared it and who accepted.
 */
export class OfferProblem extends Error {}
export type OfferStatus = 'draft' | 'approval' | 'ready' | 'sent' | 'countered' | 'accepted' | 'declined' | 'withdrawn' | 'superseded';
const OPEN: OfferStatus[] = ['draft', 'approval', 'ready', 'sent'];

export const STATUS_LABELS: Record<OfferStatus, string> = {
  draft: 'Draft', approval: 'Waiting for approval', ready: 'Approved, not sent', sent: 'With the client', countered: 'Client countered',
  accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn', superseded: 'Replaced by a later round',
};

export function offerView(row: Row) {
  return {
    id: row.id as string, round: Number(row.round), status: row.status as OfferStatus, statusLabel: STATUS_LABELS[row.status as OfferStatus] ?? row.status,
    body: JSON.parse(row.body_json) as OfferBody, worked: JSON.parse(row.worked_json) as Worked,
    total: Number(row.total), cost: row.cost == null ? null : Number(row.cost), margin: row.margin == null ? null : Number(row.margin),
    guardOk: Boolean(row.guard_ok), guardReason: row.guard_reason as string,
    madeBy: row.made_by as string, madeById: row.made_by_id as string | null, approvedBy: row.approved_by as string | null, approvedNote: row.approved_note as string,
    approvedAt: row.approved_at as string | null, sentAt: row.sent_at as string | null, validUntil: row.valid_until as string | null,
    response: row.response as string | null, clientAmount: row.client_amount == null ? null : Number(row.client_amount), clientNote: row.client_note as string,
    clientName: row.client_name as string, respondedVia: row.responded_via as string | null, respondedAt: row.responded_at as string | null,
    createdAt: row.created_at as string,
  };
}
export type OfferView = ReturnType<typeof offerView>;

/** The client's view of a round: the numbers and words they were sent, never cost, margin or internal checks. */
export const clientOffer = (row: Row) => {
  const view = offerView(row);
  return {
    id: view.id, round: view.round, status: view.status, ...clientWorked(view.worked),
    included: view.body.included ?? [], excluded: view.body.excluded ?? [], assumptions: view.body.assumptions ?? [], message: view.body.message ?? '',
    phases: (view.body.phases ?? []).map((phase) => phase.name), validUntil: view.validUntil, sentAt: view.sentAt,
    response: view.response, clientAmount: view.clientAmount, clientNote: view.clientNote, respondedAt: view.respondedAt,
  };
};

export async function workFor(claim: Row, body: OfferBody, access: Access | null) {
  const industry = industryOf(claim);
  const pack = packFor(industry);
  const settings = await commercialSettings(industry.id);
  const rel = pack.tools.includes('tiers') ? await relationship(claim.claimant_name) : null;
  return work(pack.calc, body, { settings, volumeDiscount: rel?.discount ?? 0, makerLimit: access ? access.approvalLimit : null });
}

const offersOf = (claimId: string) => all('SELECT * FROM offers WHERE claim_id = ? ORDER BY round DESC, created_at DESC', claimId);
export const openOffer = (claimId: string) => get(`SELECT * FROM offers WHERE claim_id = ? AND status IN (${OPEN.map(() => '?').join(',')}) ORDER BY round DESC LIMIT 1`, claimId, ...OPEN);
export const offerHistory = async (claimId: string) => (await offersOf(claimId)).map(offerView);

/** Starts a new round, or changes the draft that is open. */
export async function saveDraft(claim: Row, access: Access, body: OfferBody, actor: string) {
  const open = await openOffer(claim.id);
  const worked = await workFor(claim, body, access);
  const stamp = now();
  if (open && open.status === 'draft') {
    await run('UPDATE offers SET body_json = ?, worked_json = ?, total = ?, cost = ?, margin = ?, guard_ok = ?, guard_reason = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(body), JSON.stringify(worked), worked.total, worked.cost, worked.margin, worked.guard.ok ? 1 : 0, worked.guard.reason, stamp, open.id);
    return offerView((await get('SELECT * FROM offers WHERE id = ?', open.id))!);
  }
  if (open && open.status !== 'sent') throw new OfferProblem('A round is waiting for approval or to be sent. Send or withdraw it first.');
  // Revising an offer the client has: the old round is replaced once the new one goes out.
  const last = await get('SELECT MAX(round) AS n FROM offers WHERE claim_id = ?', claim.id);
  const id = crypto.randomUUID();
  await run(
    `INSERT INTO offers (id, org_id, claim_id, round, status, body_json, worked_json, total, cost, margin, guard_ok, guard_reason, made_by_id, made_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, orgId(), claim.id, Number(last?.n ?? 0) + 1, JSON.stringify(body), JSON.stringify(worked), worked.total, worked.cost, worked.margin,
    worked.guard.ok ? 1 : 0, worked.guard.reason, access.user.id, actor, stamp, stamp,
  );
  return offerView((await get('SELECT * FROM offers WHERE id = ?', id))!);
}

/** People who may clear an offer outside the guardrails: allowed to, able to see the file, not its maker, and for amounts paid out, within their limit. */
async function approversFor(claim: Row, offer: Row) {
  const ids = await peopleWith('offers.approve');
  const { accessFor, canSeeClaim } = await import('./access.ts');
  const payout = packFor(industryOf(claim)).calc === 'settlement';
  const out: string[] = [];
  for (const id of ids) {
    if (id === offer.made_by_id) continue;
    const person = await get('SELECT * FROM users WHERE id = ?', id);
    if (!person) continue;
    const access = await accessFor(person);
    if (payout && access.approvalLimit !== null && access.approvalLimit < Number(offer.total)) continue;
    if (await canSeeClaim(access, claim.id)) out.push(id);
  }
  return out;
}

/** Finishes a draft: inside the guardrails it is ready to send; outside them it waits for a second person. */
export async function submitOffer(claim: Row, access: Access, actor: string) {
  const open = await openOffer(claim.id);
  if (!open || open.status !== 'draft') throw new OfferProblem('There is no draft to finish.');
  const worked = await workFor(claim, JSON.parse(open.body_json), access);
  if (worked.total <= 0) throw new OfferProblem('The offer has no amount yet.');
  const status: OfferStatus = worked.guard.ok ? 'ready' : 'approval';
  await run('UPDATE offers SET status = ?, worked_json = ?, total = ?, cost = ?, margin = ?, guard_ok = ?, guard_reason = ?, updated_at = ? WHERE id = ?',
    status, JSON.stringify(worked), worked.total, worked.cost, worked.margin, worked.guard.ok ? 1 : 0, worked.guard.reason, now(), open.id);
  const pack = packFor(industryOf(claim));
  if (status === 'approval') {
    const approvers = await approversFor(claim, { ...open, total: worked.total });
    await audit(actor, `Asked for approval of a ${pack.offer.toLowerCase()}`, claim.ref, `Round ${open.round}, ${worked.total.toLocaleString('en')}: ${worked.guard.reason}`, 'file');
    await notify(approvers, { kind: 'approval', title: `${claim.ref}: ${pack.offer.toLowerCase()} needs your approval`, body: `${actor} prepared round ${open.round}. ${worked.guard.reason}`, claimId: claim.id });
    const row = offerView((await get('SELECT * FROM offers WHERE id = ?', open.id))!);
    return approvers.length ? row : { ...row, warning: 'Nobody else can approve this yet. An Owner can.' };
  }
  await audit(actor, `Prepared a ${pack.offer.toLowerCase()}`, claim.ref, `Round ${open.round}, ${worked.total.toLocaleString('en')}`, 'file');
  return offerView((await get('SELECT * FROM offers WHERE id = ?', open.id))!);
}

export async function settleOffer(claim: Row, offerId: string, access: Access, approve: boolean, note: string, actor: string) {
  const offer = await get('SELECT * FROM offers WHERE id = ? AND claim_id = ?', offerId, claim.id);
  if (!offer || offer.status !== 'approval') throw new OfferProblem('This round is not waiting for approval.');
  if (offer.made_by_id === access.user.id) throw new OfferProblem('Someone else must approve an offer you prepared.');
  if (packFor(industryOf(claim)).calc === 'settlement' && access.approvalLimit !== null && access.approvalLimit < Number(offer.total)) {
    throw new OfferProblem(`This is above your approval limit of ${access.approvalLimit.toLocaleString('en')}.`);
  }
  const taken = await run("UPDATE offers SET status = ?, approved_by = ?, approved_note = ?, approved_at = ?, updated_at = ? WHERE id = ? AND status = 'approval'",
    approve ? 'ready' : 'draft', approve ? actor : null, note, approve ? now() : null, now(), offer.id);
  if (!taken.changes) throw new OfferProblem('Someone settled it a moment ago.');
  await audit(actor, approve ? 'Approved an offer outside the guardrails' : 'Sent an offer back', claim.ref, `Round ${offer.round}${note ? `: ${note}` : ''}`, 'file');
  await notify([offer.made_by_id], {
    kind: 'decided', title: `${claim.ref}: round ${offer.round} ${approve ? 'approved, ready to send' : 'sent back to you'}`, body: note || undefined, claimId: claim.id,
  }, access.user.id);
  return offerView((await get('SELECT * FROM offers WHERE id = ?', offer.id))!);
}

/** Sends a ready round to the client: it appears on their private link, and is emailed when the file has an address. */
export async function sendOffer(claim: Row, actor: string) {
  const open = await openOffer(claim.id);
  if (!open || open.status !== 'ready') throw new OfferProblem(open?.status === 'approval' ? 'This round is still waiting for approval.' : 'Finish the draft first.');
  const industry = industryOf(claim);
  const pack = packFor(industry);
  const settings = await commercialSettings(industry.id);
  const stamp = now();
  const valid = new Date(Date.now() + settings.validDays * 864e5).toISOString();
  await run("UPDATE offers SET status = 'superseded', updated_at = ? WHERE claim_id = ? AND status IN ('sent','countered') AND id <> ?", stamp, claim.id, open.id);
  await run("UPDATE offers SET status = 'sent', sent_at = ?, valid_until = ?, updated_at = ? WHERE id = ?", stamp, valid, stamp, open.id);
  const link = portalLink(claim);
  let emailed = false;
  if (claim.contact_email) {
    const amount = `${settings.currency ? `${settings.currency} ` : ''}${Number(open.total).toLocaleString('en')}`;
    emailed = await sendSystemEmail(claim.contact_email, `${pack.offer} for ${industry.words.file} ${claim.ref}`,
      `${pack.client.intro}\n\n${pack.total}: ${amount}\n\nSee the details and reply here:\n${link}\n\nIt is valid until ${valid.slice(0, 10)}.`).then(() => true, () => false);
  }
  await audit(actor, `Sent a ${pack.offer.toLowerCase()} to the client`, claim.ref, `Round ${open.round}, ${Number(open.total).toLocaleString('en')}`, 'file');
  await emit('offer.sent', { fileId: claim.id, ref: claim.ref, round: Number(open.round), total: Number(open.total), validUntil: valid });
  return { offer: offerView((await get('SELECT * FROM offers WHERE id = ?', open.id))!), link, emailed };
}

export async function withdrawOffer(claim: Row, actor: string) {
  const open = await openOffer(claim.id);
  if (!open) throw new OfferProblem('There is no open round.');
  await run("UPDATE offers SET status = 'withdrawn', updated_at = ? WHERE id = ?", now(), open.id);
  await audit(actor, 'Withdrew an offer', claim.ref, `Round ${open.round}`, 'file');
}

/** The client's answer, from their private link or recorded by staff after a call. */
export async function answerOffer(claim: Row, input: { response: 'accepted' | 'declined' | 'countered'; amount?: number; note?: string; name?: string }, via: 'client' | string) {
  const offer = await get("SELECT * FROM offers WHERE claim_id = ? AND status = 'sent' ORDER BY round DESC LIMIT 1", claim.id);
  if (!offer) throw new OfferProblem('There is no offer waiting for an answer.');
  if (via === 'client' && offer.valid_until && offer.valid_until < now()) throw new OfferProblem('This offer has expired. Ask for a new one.');
  if (input.response === 'countered' && !(Number(input.amount) > 0)) throw new OfferProblem('Enter the amount you propose.');
  const stamp = now();
  const taken = await run(
    "UPDATE offers SET status = ?, response = ?, client_amount = ?, client_note = ?, client_name = ?, responded_via = ?, responded_at = ?, updated_at = ? WHERE id = ? AND status = 'sent'",
    input.response, input.response, input.response === 'countered' ? Number(input.amount) : null, (input.note ?? '').slice(0, 2000), (input.name ?? '').slice(0, 200),
    via === 'client' ? 'client' : `recorded by ${via}`, stamp, stamp, offer.id,
  );
  if (!taken.changes) throw new OfferProblem('This offer was answered a moment ago.');
  const pack = packFor(industryOf(claim));
  const words = { accepted: 'accepted', declined: 'declined', countered: 'countered' }[input.response];
  const who = via === 'client' ? (input.name?.trim() || 'The client') : via;
  await audit(who, `The client ${words} the ${pack.offer.toLowerCase()}`, claim.ref,
    `Round ${offer.round}${input.response === 'countered' ? `, counter ${Number(input.amount).toLocaleString('en')}` : ''}${input.note ? `: ${input.note}` : ''}`, 'file');
  await notify([offer.made_by_id, claim.assigned_to], {
    kind: 'offer', title: `${claim.ref}: the client ${words} round ${offer.round}`,
    body: input.response === 'countered' ? `They propose ${Number(input.amount).toLocaleString('en')}.${input.note ? `\n\n${input.note}` : ''}` : input.note || undefined, claimId: claim.id,
  });
  await emit('offer.answered', { fileId: claim.id, ref: claim.ref, round: Number(offer.round), response: input.response, total: Number(offer.total), counter: input.amount ?? null });
  return offerView((await get('SELECT * FROM offers WHERE id = ?', offer.id))!);
}
