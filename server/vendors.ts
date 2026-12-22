import { randomBytes } from 'node:crypto';
import { hashToken } from './auth.ts';
import { all, get, now, run, type Row } from './db.ts';

/**
 * Outside vendors: the assessors, valuers, counsel, transporters and contractors a client sends work to. Each
 * organisation keeps its own directory, in its own words. A vendor has one account by email, so one assessor can work
 * for several insurers and see all their jobs in one place, but only ever the job and the documents shared for it.
 */
export type VendorPack = { word: string; words: string; services: string[] };
export const VENDOR_PACKS: Record<string, VendorPack> = {
  insurance: { word: 'service provider', words: 'service providers', services: ['Motor assessment', 'Loss adjusting', 'Investigation', 'Repairs', 'Towing and storage', 'Medical assessment', 'Salvage'] },
  lending: { word: 'service provider', words: 'service providers', services: ['Property valuation', 'Vehicle inspection', 'Conveyancing', 'Credit check', 'Debt collection', 'Insurance'] },
  legal: { word: 'outside firm or expert', words: 'outside firms and experts', services: ["Counsel's opinion", 'Correspondent attorney', 'Expert witness', 'Sheriff service', 'Tracing agent', 'Translation', 'Court reporting'] },
  customs: { word: 'partner', words: 'partners', services: ['Road transport', 'Warehousing', 'Inspection', 'Fumigation', 'Cargo insurance', 'Port handling'] },
  property: { word: 'contractor', words: 'contractors', services: ['Repairs and maintenance', 'Inspection', 'Cleaning', 'Electrical certificate', 'Plumbing', 'Pest control', 'Locksmith'] },
  hiring: { word: 'screening partner', words: 'screening partners', services: ['Background check', 'Reference check', 'Qualification check', 'Medical assessment', 'Relocation'] },
};
export const vendorPack = (industry: string) => VENDOR_PACKS[industry] ?? VENDOR_PACKS.insurance;

export const JOB_STATUS: Record<string, string> = {
  sent: 'Waiting for them to accept', accepted: 'Accepted', declined: 'Declined', in_progress: 'Working on it', submitted: 'Work handed in',
  completed: 'Completed', cancelled: 'Cancelled',
};
export const OPEN_JOBS = ['sent', 'accepted', 'in_progress', 'submitted'];

export function jobView(row: Row) {
  return {
    id: row.id as string, claimId: row.claim_id as string, vendorId: row.vendor_id as string, vendorName: (row.vendor_name as string | undefined) ?? '',
    service: row.service as string, instructions: row.instructions as string, dueAt: row.due_at as string | null,
    status: row.status as string, statusLabel: JOB_STATUS[row.status as string] ?? row.status, sharedDocs: JSON.parse(row.shared_docs_json) as string[],
    vendorNote: row.vendor_note as string, quoteAmount: row.quote_amount == null ? null : Number(row.quote_amount),
    invoiceAmount: row.invoice_amount == null ? null : Number(row.invoice_amount), invoiceNote: row.invoice_note as string, invoiceStatus: row.invoice_status as string,
    invoiceReason: row.invoice_reason as string, rating: row.rating == null ? null : Number(row.rating), ratingNote: row.rating_note as string,
    createdBy: row.created_by as string, acceptedAt: row.accepted_at as string | null, submittedAt: row.submitted_at as string | null,
    completedAt: row.completed_at as string | null, createdAt: row.created_at as string,
    overdue: Boolean(row.due_at && row.due_at < now() && OPEN_JOBS.includes(row.status as string) && row.status !== 'submitted'),
  };
}

/** How a vendor has done for this organisation: open work, ratings, turnaround, keeping to dates and spend. */
export async function vendorStats(vendorId: string) {
  const rows = await all('SELECT * FROM jobs WHERE vendor_id = ?', vendorId);
  const done = rows.filter((row) => row.status === 'completed');
  const rated = done.filter((row) => row.rating != null);
  const turnaround = done.filter((row) => row.submitted_at).map((row) => (Date.parse(row.submitted_at) - Date.parse(row.created_at)) / 864e5);
  const dated = done.filter((row) => row.due_at && row.submitted_at);
  return {
    open: rows.filter((row) => OPEN_JOBS.includes(row.status)).length, completed: done.length,
    overdue: rows.filter((row) => row.due_at && row.due_at < now() && ['sent', 'accepted', 'in_progress'].includes(row.status)).length,
    rating: rated.length ? Math.round((rated.reduce((sum, row) => sum + Number(row.rating), 0) / rated.length) * 10) / 10 : null,
    ratings: rated.length,
    turnaroundDays: turnaround.length ? Math.round((turnaround.reduce((a, b) => a + b, 0) / turnaround.length) * 10) / 10 : null,
    onTime: dated.length ? Math.round((dated.filter((row) => row.submitted_at <= row.due_at).length / dated.length) * 100) : null,
    spend: rows.filter((row) => ['approved', 'paid'].includes(row.invoice_status)).reduce((sum, row) => sum + Number(row.invoice_amount ?? 0), 0),
  };
}

// ---- Vendor accounts and sign-in ----
export const VENDOR_COOKIE = 'claimsflow_vendor';

/** The account for this email, made if needed. A new account gets a link to choose a password, valid for 14 days. */
export async function accountFor(email: string, name: string) {
  const clean = email.toLowerCase().trim();
  let account = await get('SELECT * FROM vendor_accounts WHERE email = ?', clean);
  if (!account) {
    await run('INSERT INTO vendor_accounts (id, email, name, created_at) VALUES (?, ?, ?, ?)', crypto.randomUUID(), clean, name, now());
    account = (await get('SELECT * FROM vendor_accounts WHERE email = ?', clean))!;
  }
  return account;
}
export async function vendorInvite(accountId: string) {
  const token = randomBytes(24).toString('base64url');
  await run('UPDATE vendor_accounts SET invite_hash = ?, invite_expires = ? WHERE id = ?', hashToken(token), new Date(Date.now() + 14 * 864e5).toISOString(), accountId);
  return token;
}
export const accountByInvite = (token: string) => get('SELECT * FROM vendor_accounts WHERE invite_hash = ? AND invite_expires > ?', hashToken(token), now());

export async function startVendorSession(accountId: string) {
  const token = randomBytes(32).toString('base64url');
  await run('DELETE FROM vendor_sessions WHERE expires_at < ?', now());
  await run('INSERT INTO vendor_sessions (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)', hashToken(token), accountId, new Date(Date.now() + 7 * 864e5).toISOString(), now());
  await run('UPDATE vendor_accounts SET last_login_at = ? WHERE id = ?', now(), accountId);
  return token;
}
export const vendorForSession = (token: string | undefined) =>
  token ? get('SELECT a.* FROM vendor_sessions s JOIN vendor_accounts a ON a.id = s.account_id WHERE s.token_hash = ? AND s.expires_at > ?', hashToken(token), now()) : Promise.resolve(undefined);
export const endVendorSession = (token: string) => run('DELETE FROM vendor_sessions WHERE token_hash = ?', hashToken(token));

/** A job this vendor account may see: theirs, for an active organisation, and for a vendor record that is not paused. */
export const jobForAccount = (jobId: string, accountId: string) =>
  get(
    `SELECT j.*, v.name AS vendor_name, v.status AS vendor_status, o.name AS org_name, o.logo AS org_logo, o.industry AS org_industry
     FROM jobs j JOIN vendors v ON v.id = j.vendor_id JOIN organisations o ON o.id = j.org_id
     WHERE j.id = ? AND v.account_id = ? AND o.status = 'active'`,
    jobId, accountId,
  );
