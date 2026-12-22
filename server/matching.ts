import { all, get, orgId, type Row } from './db.ts';

/**
 * Finds which open files an incoming message could belong to, and how sure that is. Scores add up across signals:
 * the email thread and the file's own reference settle it; a policy, loan or matter number nearly does; a registration
 * or the sender's address only points. Every lookup goes through an index, so this stays fast with many files.
 */
export type Candidate = { claimId: string; ref: string; name: string; score: number; reasons: string[] };

export const compact = (value: unknown) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export const SCORES = { thread: 100, ref: 100, reference: 80, subject: 55, sender: 30, name: 20 } as const;
/** At or above this, with no close second, a message is attached without asking anyone. */
export const SURE = 80;
/** Below this a candidate is not worth showing. */
export const WORTH_SHOWING = 30;

/** Runs of one to three neighbouring words, joined, so "ABC 123 GP" can match a registration stored as ABC123GP. */
function grams(text: string, max = 800): string[] {
  const words = text.slice(0, 6000).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i < words.length && out.size < max; i += 1) {
    let joined = '';
    for (let n = 0; n < 3 && i + n < words.length; n += 1) {
      joined += words[i + n];
      if (joined.length >= 4 && /\d/.test(joined)) out.add(joined);
    }
  }
  return [...out];
}

export async function findCandidates(input: { text: string; sender: string; threadIds: string[]; orgCode: string }): Promise<Candidate[]> {
  const org = orgId();
  const found = new Map<string, Candidate>();
  const note = (row: Row, points: number, reason: string) => {
    const entry: Candidate = found.get(row.id) ?? { claimId: row.id, ref: row.ref, name: row.claimant_name ?? '', score: 0, reasons: [] };
    if (entry.reasons.includes(reason)) return;
    entry.score += points;
    entry.reasons.push(reason);
    found.set(row.id, entry);
  };
  const open = 'org_id = ? AND handed_over_at IS NULL';

  // A reply to something ClaimsFlow sent, or to an email already on a file.
  const ids = input.threadIds.filter(Boolean).slice(0, 50);
  if (ids.length) {
    const marks = ids.map(() => '?').join(',');
    const threaded = await all(
      `SELECT id, ref, claimant_name FROM claims WHERE ${open} AND (id IN (SELECT claim_id FROM outgoing WHERE org_id = ? AND message_id IN (${marks}))
         OR ref IN (SELECT claim_ref FROM emails_seen WHERE org_id = ? AND message_id IN (${marks})))`,
      org, org, ...ids, org, ...ids.map((id) => `${org}:${id}`),
    );
    for (const row of threaded) note(row, SCORES.thread, 'Reply in the same email thread');
  }

  // The file's own reference, such as CF-2026-00042, however it was typed.
  const code = input.orgCode.replace(/[^A-Za-z0-9]/g, '');
  const refPattern = new RegExp(`\\b${code}\\s*[-/ ]?\\s*(\\d{4})\\s*[-/ ]?\\s*(\\d{1,5})\\b`, 'gi');
  const refs = [...input.text.matchAll(refPattern)].map((match) => `${input.orgCode}-${match[1]}-${match[2].padStart(5, '0')}`);
  if (refs.length) {
    const rows = await all(`SELECT id, ref, claimant_name FROM claims WHERE ${open} AND ref IN (${refs.map(() => '?').join(',')})`, org, ...refs);
    for (const row of rows) note(row, SCORES.ref, `Quotes the reference ${row.ref}`);
  }

  // Policy, loan or matter numbers, and registrations or other subjects, through their stored compact forms.
  const words = grams(input.text);
  if (words.length) {
    const marks = words.map(() => '?').join(',');
    const rows = await all(
      `SELECT id, ref, claimant_name, reference_norm, subject_norm FROM claims WHERE ${open} AND (reference_norm IN (${marks}) OR subject_norm IN (${marks})) LIMIT 25`,
      org, ...words, ...words,
    );
    const set = new Set(words);
    for (const row of rows) {
      if (row.reference_norm && set.has(row.reference_norm)) note(row, SCORES.reference, 'Mentions its reference number');
      if (row.subject_norm && set.has(row.subject_norm)) note(row, SCORES.subject, 'Mentions its registration or subject');
    }
  }

  // Sent by the file's own contact.
  const sender = input.sender.toLowerCase().trim();
  if (sender) {
    const rows = await all(`SELECT id, ref, claimant_name FROM claims WHERE ${open} AND lower(contact_email) = ? ORDER BY updated_at DESC LIMIT 5`, org, sender);
    for (const row of rows) note(row, SCORES.sender, 'Sent by the contact on this file');
  }

  // The person's name, only to strengthen a file already found.
  const haystack = compact(input.text);
  for (const entry of found.values()) {
    const name = compact(entry.name);
    if (name.length >= 6 && haystack.includes(name)) {
      entry.score += SCORES.name;
      entry.reasons.push('Names the same person');
    }
  }
  return [...found.values()].map((entry) => ({ ...entry, score: Math.min(entry.score, 150) })).sort((a, b) => b.score - a.score).slice(0, 5);
}

/** Whether the best candidate is clear enough to attach without asking anyone. */
export function clearWinner(candidates: Candidate[]): Candidate | null {
  const [top, second] = candidates;
  if (!top || top.score < SURE) return null;
  if (second && second.score >= top.score - 25) return null;
  return top;
}

export const claimByRef = (ref: string) => get('SELECT * FROM claims WHERE org_id = ? AND ref = ?', orgId(), ref);
