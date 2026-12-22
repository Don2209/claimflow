import { portalLink, requestView } from './claims.ts';
import { all, audit, get, now, orgId, run, setSetting, setting, type Row } from './db.ts';
import { industryOf } from './industries.ts';

/**
 * Requests for missing documents. ClaimsFlow drafts one as soon as a file is short of something on its checklist, keeps
 * it up to date until it goes, sends it (after a person approves it, unless the organisation turned approval off),
 * reminds the recipient, and closes it when everything has arrived.
 */
export type RequestSettings = { approval: boolean; remindAfterDays: number; maxReminders: number };
const DEFAULTS: RequestSettings = { approval: true, remindAfterDays: 3, maxReminders: 2 };

export async function requestSettings(): Promise<RequestSettings> {
  return { ...DEFAULTS, ...JSON.parse(await setting('requests', '{}')) };
}
export async function saveRequestSettings(next: RequestSettings) {
  await setSetting('requests', JSON.stringify(next));
}

const OPEN = "('draft','approved','sent')";
const sameItems = (a: string[], b: string[]) => a.length === b.length && a.every((item) => b.includes(item));

function draftFor(claim: Row, missing: string[]) {
  const { words } = industryOf(claim);
  // The AI's draft is used when it has one, because it is written for this file.
  if (claim.draft_subject && claim.draft_body && missing.every((item) => claim.draft_body.includes(item))) {
    return { subject: claim.draft_subject as string, body: claim.draft_body as string };
  }
  return {
    subject: `Documents still needed for ${words.file} ${claim.ref}`,
    body: [
      'Hello,',
      '',
      `Thank you for your documents for ${words.file} ${claim.ref}. To carry on, we still need:`,
      '',
      ...missing.map((item) => `- ${item}`),
      '',
      `Please send them as soon as you can, quoting ${claim.ref}.`,
      '',
      `Kind regards,`,
      `The ${words.team}`,
    ].join('\n'),
  };
}

/** Makes sure a file that is short of documents has a request on its way, matching what is missing now. */
export async function ensureRequest(claimId: string, missing: string[]) {
  const claim = await get('SELECT * FROM claims WHERE id = ?', claimId);
  if (!claim || !missing.length || claim.handed_over_at) return;
  const open = await get(`SELECT * FROM document_requests WHERE claim_id = ? AND status IN ${OPEN} ORDER BY created_at DESC LIMIT 1`, claimId);
  if (open) {
    const items = JSON.parse(open.items_json) as string[];
    if (sameItems(items, missing)) return;
    // A draft nobody has touched follows the checklist. A sent request stands; a new one is drafted only for anything it did not ask for.
    if (open.status !== 'sent' && !open.edited) {
      const draft = draftFor(claim, missing);
      await run('UPDATE document_requests SET items_json = ?, subject = ?, body = ?, recipient = COALESCE(NULLIF(recipient, \'\'), ?), updated_at = ? WHERE id = ?',
        JSON.stringify(missing), draft.subject, draft.body, claim.contact_email, now(), open.id);
      return;
    }
    if (open.status === 'sent' && missing.every((item) => items.includes(item))) return;
  }
  const draft = draftFor(claim, missing);
  const id = crypto.randomUUID();
  await run(
    `INSERT INTO document_requests (id, org_id, claim_id, items_json, recipient, subject, body, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 'ClaimsFlow', ?, ?)`,
    id, claim.org_id, claim.id, JSON.stringify(missing), claim.contact_email, draft.subject, draft.body, now(), now(),
  );
  await audit('ClaimsFlow', 'Drafted a request for missing documents', claim.ref, missing.join(', '), 'request');
  const settings = await requestSettings();
  if (!settings.approval && claim.contact_email) {
    await sendRequest(id, 'ClaimsFlow', 'email').catch((error) => console.error('Request not sent automatically:', error));
  }
}

/** Everything asked for has arrived: sent requests are fulfilled, drafts no longer needed are withdrawn. */
export async function fulfilRequests(claimId: string) {
  const open = await all(`SELECT id, status FROM document_requests WHERE claim_id = ? AND status IN ${OPEN}`, claimId);
  if (!open.length) return;
  await run(`UPDATE document_requests SET status = CASE WHEN status = 'sent' THEN 'fulfilled' ELSE 'cancelled' END, fulfilled_at = ?, updated_at = ? WHERE claim_id = ? AND status IN ${OPEN}`, now(), now(), claimId);
  const claim = await get('SELECT ref FROM claims WHERE id = ?', claimId);
  if (open.some((row) => row.status === 'sent')) await audit('ClaimsFlow', 'All requested documents received', claim?.ref ?? null, '', 'request');
}

export class RequestProblem extends Error {}

/** Sends a request. `via: 'own'` records one a person sent from their own mail app. */
export async function sendRequest(requestId: string, actor: string, via: 'email' | 'own') {
  const request = await get('SELECT * FROM document_requests WHERE id = ? AND org_id = ?', requestId, orgId());
  if (!request) throw new RequestProblem('Request not found.');
  if (!['draft', 'approved'].includes(request.status)) throw new RequestProblem('This request has already gone.');
  if (!request.recipient) throw new RequestProblem('Add who it goes to first.');
  const claim = (await get('SELECT * FROM claims WHERE id = ?', request.claim_id))!;
  if (via === 'email') {
    const { canSend, sendForClaim } = await import('./email.ts');
    if (!(await canSend())) throw new RequestProblem('Sending is not set up, so send it from your own email.');
    await sendForClaim(claim, { to: request.recipient, subject: request.subject, text: `${request.body}\n\nUpload the documents here:\n${portalLink(claim)}` });
  }
  await run("UPDATE document_requests SET status = 'sent', sent_at = ?, approved_by = COALESCE(approved_by, ?), via = ?, updated_at = ? WHERE id = ?", now(), actor, via, now(), request.id);
  await run('UPDATE claims SET draft_sent_at = ?, contact_email = COALESCE(NULLIF(contact_email, \'\'), ?), updated_at = ? WHERE id = ?', now(), request.recipient, now(), claim.id);
  await audit(actor, 'Approved and sent the request email', claim.ref, `To ${request.recipient}${via === 'own' ? ', from own email' : ''}`, 'request');
  const { emit } = await import('./webhooks.ts');
  await emit('request.sent', { fileId: claim.id, ref: claim.ref, items: JSON.parse(request.items_json || '[]'), via });
}

/** Reminds whoever has not sent what was asked for. Run by the scheduler. */
export async function sendReminders() {
  const settings = await requestSettings();
  if (!settings.remindAfterDays || !settings.maxReminders) return;
  const { canSend, sendForClaim } = await import('./email.ts');
  if (!(await canSend())) return;
  const due = new Date(Date.now() - settings.remindAfterDays * 864e5).toISOString();
  const rows = await all(
    `SELECT r.*, c.ref, c.portal_token, c.org_id AS claim_org, c.missing_json FROM document_requests r JOIN claims c ON c.id = r.claim_id
     WHERE r.org_id = ? AND r.status = 'sent' AND r.via = 'email' AND r.reminders_sent < ? AND COALESCE(r.last_reminder_at, r.sent_at) < ? AND c.handed_over_at IS NULL LIMIT 50`,
    orgId(), settings.maxReminders, due,
  );
  for (const row of rows) {
    const still = (JSON.parse(row.missing_json) as string[]).filter((item) => (JSON.parse(row.items_json) as string[]).includes(item));
    if (!still.length) continue;
    const claim = (await get('SELECT * FROM claims WHERE id = ?', row.claim_id))!;
    try {
      await sendForClaim(claim, {
        to: row.recipient,
        subject: `Reminder: ${row.subject}`,
        text: [`Hello,`, '', `This is a reminder that we still need the following for ${row.ref}:`, '', ...still.map((item) => `- ${item}`), '', 'Upload them here:', portalLink(claim)].join('\n'),
      });
      await run('UPDATE document_requests SET reminders_sent = reminders_sent + 1, last_reminder_at = ?, updated_at = ? WHERE id = ?', now(), now(), row.id);
      await audit('ClaimsFlow', 'Sent a reminder for missing documents', row.ref, `To ${row.recipient}`, 'request');
    } catch (error) {
      console.error('Reminder not sent:', error);
    }
  }
}

export async function requestById(id: string) {
  const row = await get('SELECT * FROM document_requests WHERE id = ? AND org_id = ?', id, orgId());
  return row ? requestView(row) : null;
}
