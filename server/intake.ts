import { simpleParser, type ParsedMail } from 'mailparser';
import { sortMessage } from './ai.ts';
import { later } from './background.ts';
import { createClaim, currentOrganisation } from './claims.ts';
import { config } from './config.ts';
import { all, audit, batch, get, now, orgId, run, withOrg, type Row } from './db.ts';
import { deleteFile, readFile, saveFile } from './files.ts';
import { industryOf } from './industries.ts';
import { clearWinner, findCandidates, SCORES, WORTH_SHOWING, type Candidate } from './matching.ts';
import { addDocument, FileRejected, refreshRuleChecks, startReading } from './pipeline.ts';

/**
 * Everything arriving by email is sorted before anyone is given work:
 *   correspondence   attaches to the file it belongs to, never opening a second one, so it never counts as new work;
 *   new_file         opens a file;
 *   not_relevant     is recorded and left;
 *   unsure           waits in the triage queue, with its attachments held, until a person decides.
 */
const MIN_INLINE_BYTES = 30 * 1024; // Smaller inline images are logos and signatures.
const REPLY = /^\s*(re|fw|fwd|aw|tr|sv|vs)\s*(\[\d+\])?\s*:/i;
type Kind = 'new_file' | 'correspondence' | 'not_relevant' | 'unsure';
type Decision = { kind: Kind; confidence: 'high' | 'medium' | 'low'; claim: Candidate | null; candidates: Candidate[]; reasons: string[] };

const seenKey = (messageId: string) => `${orgId()}:${messageId}`;

async function decide(mail: ParsedMail, attachments: number, orgCode: string): Promise<Decision> {
  const subject = mail.subject ?? '';
  const threadIds = [mail.inReplyTo, ...[mail.references ?? []].flat()].filter(Boolean) as string[];
  const candidates = (await findCandidates({
    text: `${subject}\n${mail.text ?? ''}`, sender: mail.from?.value[0]?.address ?? '', threadIds, orgCode,
  })).filter((candidate) => candidate.score >= WORTH_SHOWING);
  const winner = clearWinner(candidates);
  if (winner) return { kind: 'correspondence', confidence: 'high', claim: winner, candidates, reasons: winner.reasons };
  const isReply = REPLY.test(subject) || threadIds.length > 0;
  // The same sender alone proves little: brokers send many new files from one address. It only counts on a reply.
  const strong = candidates.filter((candidate) => candidate.score >= SCORES.subject);
  if (strong.length || (isReply && candidates.length)) return { kind: 'unsure', confidence: 'low', claim: null, candidates, reasons: ['Looks like it could belong to an open file, but not clearly enough to attach it.'] };
  if (!attachments) {
    return isReply
      ? { kind: 'unsure', confidence: 'low', claim: null, candidates, reasons: ['A reply with no documents that matches no open file.'] }
      : { kind: 'not_relevant', confidence: 'medium', claim: null, candidates, reasons: ['No documents, and nothing that matches an open file.'] };
  }
  if (isReply) return { kind: 'unsure', confidence: 'low', claim: null, candidates, reasons: ['A reply or forward with documents, but no reference to an open file.'] };
  return { kind: 'new_file', confidence: candidates.length ? 'medium' : 'high', claim: null, candidates, reasons: [candidates.length ? 'New email with documents. The sender has other open files, but nothing in it refers to one.' : 'New email with documents and no reference to any open file.'] };
}

/** When the rules are unsure, the AI may settle it. It only ever picks from the candidates; anything less than sure stays with a person. */
async function askAi(mail: ParsedMail, names: string[], decision: Decision): Promise<Decision> {
  if (!config.aiConfigured) return decision;
  try {
    const sorting = await sortMessage({
      from: mail.from?.text ?? '', subject: mail.subject ?? '', text: (mail.text ?? '').slice(0, 4000), attachments: names,
      candidate_open_files: decision.candidates.map((candidate) => ({ reference: candidate.ref, name: candidate.name, why: candidate.reasons })),
    }, await (await import('./claims.ts')).currentIndustry());
    if (sorting.confidence !== 'high') return { ...decision, reasons: [...decision.reasons, `AI was unsure: ${sorting.reason}`] };
    if (sorting.kind === 'correspondence') {
      const pick = decision.candidates.find((candidate) => candidate.ref === sorting.file_reference);
      return pick ? { ...decision, kind: 'correspondence', confidence: 'medium', claim: pick, reasons: [...pick.reasons, `AI: ${sorting.reason}`] } : decision;
    }
    if (sorting.kind === 'new_file' && names.length && !decision.candidates.length) return { ...decision, kind: 'new_file', confidence: 'medium', reasons: [`AI: ${sorting.reason}`] };
    return { ...decision, reasons: [...decision.reasons, `AI: ${sorting.reason}`] };
  } catch (error) {
    console.error('Email sorting by AI failed:', error);
    return decision;
  }
}

async function addFiles(claim: Row, files: { name: string; data: Buffer }[], origin: string, actor: string) {
  const added: string[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    try {
      await addDocument(claim, file.name, file.data, origin, actor);
      added.push(file.name);
    } catch (error) {
      if (!(error instanceof FileRejected)) throw error;
      skipped.push(error.message);
    }
  }
  if (added.length) startReading();
  else await refreshRuleChecks(claim.id);
  return { added, skipped };
}

async function record(fields: Record<string, unknown>) {
  const id = crypto.randomUUID();
  const columns = Object.keys(fields);
  await run(`INSERT INTO inbound (id, org_id, created_at, ${columns.join(', ')}) VALUES (?, ?, ?, ${columns.map(() => '?').join(', ')})`, id, orgId(), now(), ...Object.values(fields));
  return id;
}

export async function ingestEmail(raw: Buffer): Promise<{ claimRef: string; added: number; skipped: string[]; waiting?: boolean } | null> {
  const mail = await simpleParser(raw);
  const messageId = mail.messageId || `no-id:${mail.date?.toISOString()}:${mail.subject}`;
  if (await get('SELECT 1 AS x FROM emails_seen WHERE message_id IN (?, ?)', seenKey(messageId), messageId)) return null;
  const org = await currentOrganisation();
  const sender = mail.from?.value[0]?.address ?? '';
  const subject = mail.subject ?? '';
  const attachments = mail.attachments.filter((item) => !(item.contentDisposition === 'inline' && item.size < MIN_INLINE_BYTES));
  const files = attachments.map((item) => ({ name: item.filename || 'attachment', data: item.content }));
  let decision = await decide(mail, files.length, org.code);
  if (decision.kind === 'unsure') decision = await askAi(mail, files.map((file) => file.name), decision);
  const base = {
    channel: 'email', sender, subject: subject.slice(0, 300), snippet: (mail.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 400),
    message_id: messageId, in_reply_to: String(mail.inReplyTo ?? ''), classification: decision.kind, confidence: decision.confidence,
    reasons_json: JSON.stringify(decision.reasons), candidates_json: JSON.stringify(decision.candidates),
  };
  const seen = (ref: string | null) => run('INSERT INTO emails_seen (message_id, claim_ref, at, org_id) VALUES (?, ?, ?, ?)', seenKey(messageId), ref, now(), orgId());

  if (decision.kind === 'not_relevant') {
    await record({ ...base, status: 'resolved' });
    await audit('Email inbox', 'Ignored email with no attachments and no matching file', null, `From ${sender}: "${subject}"`, 'intake');
    await seen(null);
    return null;
  }

  if (decision.kind === 'unsure') {
    // The attachments are kept aside, unread, until someone decides where they go.
    const held = [];
    for (const file of files) {
      const id = crypto.randomUUID();
      await saveFile(id, file.data);
      held.push({ id, name: file.name, size: file.data.length });
    }
    await record({ ...base, status: 'waiting', files_json: JSON.stringify(held) });
    await audit('Email inbox', 'Email waiting to be sorted', null, `From ${sender}: "${subject}". ${decision.reasons[0] ?? ''}`, 'intake');
    await seen(null);
    return { claimRef: '', added: 0, skipped: [], waiting: true };
  }

  const isNew = decision.kind === 'new_file';
  const claim = isNew
    ? await createClaim({ contact_email: sender, source: sender.split('@')[1] ?? '', notes: `From email: ${subject || '(no subject)'}` }, 'Email inbox')
    : (await get('SELECT * FROM claims WHERE id = ?', decision.claim!.claimId))!;
  const { added, skipped } = await addFiles(claim, files, 'email', 'Email inbox');
  await record({ ...base, status: 'auto', claim_id: claim.id });
  await audit('Email inbox', isNew ? 'Received email' : 'Received correspondence', claim.ref,
    `From ${sender}: "${subject}". ${added.length} added, ${skipped.length} skipped. ${isNew ? '' : `Matched: ${decision.reasons.join('; ')}. `}${skipped.join(' ')}`, 'intake');
  await run('UPDATE claims SET updated_at = ? WHERE id = ?', now(), claim.id);
  await seen(claim.ref);
  const { acknowledge } = await import('./email.ts');
  later(acknowledge(mail, claim, { isNew, addedNames: added, skipped }));
  return { claimRef: claim.ref, added: added.length, skipped };
}

// ---- The triage queue. ----

export const inboundView = (row: Row) => ({
  id: row.id as string, channel: row.channel as string, sender: row.sender as string, subject: row.subject as string, snippet: row.snippet as string,
  classification: row.classification as string, confidence: row.confidence as string, reasons: JSON.parse(row.reasons_json) as string[],
  candidates: JSON.parse(row.candidates_json) as Candidate[], files: JSON.parse(row.files_json) as { id: string; name: string; size: number }[],
  status: row.status as string, claimId: row.claim_id as string | null, claimRef: (row.claim_ref as string | undefined) ?? null,
  resolvedBy: row.resolved_by as string | null, resolvedAt: row.resolved_at as string | null, createdAt: row.created_at as string,
});

export class TriageProblem extends Error {}

async function heldFiles(row: Row) {
  const held = JSON.parse(row.files_json) as { id: string; name: string }[];
  return Promise.all(held.map(async (file) => ({ ...file, data: await readFile(file.id) })));
}
async function dropHeld(row: Row) {
  for (const file of JSON.parse(row.files_json) as { id: string }[]) await deleteFile(file.id).catch(() => undefined);
}

/** A person's decision on an email the rules could not sort. */
export async function resolveInbound(id: string, action: { kind: 'attach'; claimId: string } | { kind: 'new' } | { kind: 'ignore' }, actor: string) {
  const row = await get("SELECT * FROM inbound WHERE id = ? AND org_id = ? AND status = 'waiting'", id, orgId());
  if (!row) throw new TriageProblem('This email has already been sorted.');
  // Claimed first, so two people pressing at once cannot both act on it.
  const taken = await run("UPDATE inbound SET status = 'resolving' WHERE id = ? AND status = 'waiting'", id);
  if (!taken.changes) throw new TriageProblem('Someone else is sorting this email.');
  try {
    if (action.kind === 'ignore') {
      await dropHeld(row);
      await run("UPDATE inbound SET status = 'resolved', classification = 'not_relevant', resolved_by = ?, resolved_at = ? WHERE id = ?", actor, now(), id);
      await audit(actor, 'Set aside an incoming email', null, `From ${row.sender}: "${row.subject}"`, 'intake');
      return null;
    }
    const claim = action.kind === 'attach'
      ? await get('SELECT * FROM claims WHERE id = ? AND org_id = ?', action.claimId, orgId())
      : await createClaim({ contact_email: row.sender, source: String(row.sender).split('@')[1] ?? '', notes: `From email: ${row.subject || '(no subject)'}` }, actor);
    if (!claim) throw new TriageProblem('That file was not found.');
    const files = await heldFiles(row);
    const { added } = await addFiles(claim, files, 'email', actor);
    await dropHeld(row);
    await run("UPDATE inbound SET status = 'resolved', classification = ?, claim_id = ?, resolved_by = ?, resolved_at = ? WHERE id = ?",
      action.kind === 'attach' ? 'correspondence' : 'new_file', claim.id, actor, now(), id);
    await run('UPDATE emails_seen SET claim_ref = ? WHERE message_id = ?', claim.ref, seenKey(row.message_id));
    await audit(actor, action.kind === 'attach' ? 'Attached an incoming email to this file' : 'Opened a file from an incoming email', claim.ref,
      `From ${row.sender}: "${row.subject}". ${added.length} documents.`, 'intake');
    return claim;
  } catch (error) {
    await run("UPDATE inbound SET status = 'waiting' WHERE id = ? AND status = 'resolving'", id);
    throw error;
  }
}

/** Uploads through a file's link are always correspondence on that file, and are recorded the same way. */
export async function recordUpload(claim: Row, channel: 'portal' | 'public', names: string[]) {
  if (!names.length) return;
  await withOrg(claim.org_id, () => record({
    channel, sender: channel === 'portal' ? 'Upload link' : 'Public form', subject: `${names.length} document${names.length === 1 ? '' : 's'} uploaded`,
    snippet: names.join(', ').slice(0, 400), classification: channel === 'portal' ? 'correspondence' : 'new_file', confidence: 'high',
    reasons_json: JSON.stringify([channel === 'portal' ? "Sent through the file's own upload link" : 'Started on the public form']), status: 'auto', claim_id: claim.id,
  }));
}

/** Puts one file's documents, emails and requests onto another, then removes the first. For files opened twice. */
export async function mergeClaims(fromId: string, intoId: string, actor: string) {
  const [from, into] = await Promise.all([
    get('SELECT * FROM claims WHERE id = ? AND org_id = ?', fromId, orgId()),
    get('SELECT * FROM claims WHERE id = ? AND org_id = ?', intoId, orgId()),
  ]);
  if (!from || !into || from.id === into.id) throw new TriageProblem('Choose two different files.');
  const { words } = industryOf(into);
  await batch([
    ['UPDATE documents SET claim_id = ? WHERE claim_id = ?', into.id, from.id],
    ['UPDATE inbound SET claim_id = ? WHERE claim_id = ?', into.id, from.id],
    ['UPDATE outgoing SET claim_id = ? WHERE claim_id = ?', into.id, from.id],
    ["UPDATE document_requests SET status = CASE WHEN status IN ('draft','approved') THEN 'cancelled' ELSE status END, claim_id = ? WHERE claim_id = ?", into.id, from.id],
    ['UPDATE emails_seen SET claim_ref = ? WHERE claim_ref = ?', into.ref, from.ref],
    ['DELETE FROM flags WHERE claim_id = ?', from.id],
    [`UPDATE claims SET notes = TRIM(notes || char(10) || ?), contact_email = COALESCE(NULLIF(contact_email, ''), ?), updated_at = ? WHERE id = ?`,
      `Merged from ${from.ref}.`, from.contact_email, now(), into.id],
    ['DELETE FROM claims WHERE id = ?', from.id],
  ]);
  await audit(actor, `Merged ${words.file} ${from.ref} into this one`, into.ref, '', 'file');
  await audit(actor, `Merged into ${into.ref}`, from.ref, '', 'file');
  await refreshRuleChecks(into.id);
  return into;
}

export const waitingCount = async () => Number((await get("SELECT COUNT(*) AS n FROM inbound WHERE org_id = ? AND status = 'waiting'", orgId()))?.n ?? 0);
export const inboundList = (status: string, limit: number, before?: string) =>
  all(
    `SELECT i.*, c.ref AS claim_ref FROM inbound i LEFT JOIN claims c ON c.id = i.claim_id WHERE i.org_id = ? AND ${status === 'waiting' ? "i.status = 'waiting'" : "i.status <> 'waiting'"}${before ? ' AND i.created_at < ?' : ''} ORDER BY i.created_at DESC LIMIT ?`,
    orgId(), ...(before ? [before] : []), limit,
  );
