import { Hono, type Context, type Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { checkPassword, clearFailures, hashPassword, isLockedOut, noteFailure } from '../auth.ts';
import { config } from '../config.ts';
import { all, audit, get, now, run, withOrg, type Row } from '../db.ts';
import { industries } from '../industries.ts';
import { notify } from '../notify.ts';
import { addDocument, FileRejected, startReading } from '../pipeline.ts';
import { streamFile } from '../files.ts';
import { directToStorage, received } from '../uploads.ts';
import { accountByInvite, endVendorSession, jobForAccount, jobView, startVendorSession, VENDOR_COOKIE, vendorForSession, vendorPack } from '../vendors.ts';

/**
 * The vendor portal. A vendor signs in with their own account and sees the work every client has sent them, one job at
 * a time: the instructions, the file reference and the documents shared for that job, nothing more. They accept or
 * decline, add their reports straight into the client's file, hand the work in and send an invoice.
 */
type VEnv = { Variables: { account: Row } };
export const vendorPortal = new Hono<VEnv>();

const signIn = async (c: Context, accountId: string) => {
  setCookie(c, VENDOR_COOKIE, await startVendorSession(accountId), { httpOnly: true, sameSite: 'Lax', secure: config.secureCookies, path: '/', maxAge: 7 * 86400 });
};
const requireVendor = async (c: Context<VEnv>, next: Next) => {
  const account = await vendorForSession(getCookie(c, VENDOR_COOKIE));
  if (!account) return c.json({ error: 'Sign in to continue.' }, 401);
  c.set('account', account);
  await next();
};

vendorPortal.post('/login', async (c) => {
  const { email, password } = z.object({ email: z.string().trim().toLowerCase(), password: z.string() }).parse(await c.req.json());
  const key = `vendor:${email}`;
  if (await isLockedOut(key)) return c.json({ error: 'Too many tries. Wait 15 minutes and try again.' }, 429);
  const account = await get('SELECT * FROM vendor_accounts WHERE email = ?', email);
  if (!account?.password_hash || !(await checkPassword(password, account.password_hash))) {
    await noteFailure(key);
    return c.json({ error: 'That email and password do not match.' }, 401);
  }
  await clearFailures(key);
  await signIn(c, account.id);
  return c.json({ ok: true });
});
vendorPortal.post('/logout', async (c) => {
  const token = getCookie(c, VENDOR_COOKIE);
  if (token) await endVendorSession(token);
  deleteCookie(c, VENDOR_COOKIE, { path: '/' });
  return c.json({ ok: true });
});
vendorPortal.get('/join/:token', async (c) => {
  const account = await accountByInvite(c.req.param('token'));
  return account ? c.json({ email: account.email, name: account.name }) : c.json({ error: 'This link has expired or was already used. Ask the client to send it again.' }, 404);
});
vendorPortal.post('/join/:token', async (c) => {
  const account = await accountByInvite(c.req.param('token'));
  if (!account) return c.json({ error: 'This link has expired or was already used. Ask the client to send it again.' }, 404);
  const { password, name } = z.object({ password: z.string().min(10, 'Use at least 10 characters.').max(200), name: z.string().trim().min(2).max(120).optional() }).parse(await c.req.json());
  await run('UPDATE vendor_accounts SET password_hash = ?, name = ?, invite_hash = NULL, invite_expires = NULL WHERE id = ?', await hashPassword(password), name ?? account.name, account.id);
  await signIn(c, account.id);
  return c.json({ ok: true });
});

vendorPortal.use('/me', requireVendor);
vendorPortal.use('/jobs', requireVendor);
vendorPortal.use('/jobs/*', requireVendor);

vendorPortal.get('/me', async (c) => {
  const account = c.get('account');
  const clients = await all("SELECT o.name, o.logo FROM vendors v JOIN organisations o ON o.id = v.org_id WHERE v.account_id = ? AND o.status = 'active' ORDER BY o.name", account.id);
  return c.json({ name: account.name, email: account.email, clients: clients.map((o) => ({ name: o.name as string, logo: (o.logo as string) || '' })) });
});

vendorPortal.get('/jobs', async (c) => {
  const rows = await all(
    `SELECT j.*, v.name AS vendor_name, o.name AS org_name, k.ref FROM jobs j JOIN vendors v ON v.id = j.vendor_id JOIN organisations o ON o.id = j.org_id JOIN claims k ON k.id = j.claim_id
     WHERE v.account_id = ? AND o.status = 'active' ORDER BY CASE WHEN j.status IN ('sent','accepted','in_progress') THEN 0 ELSE 1 END, COALESCE(j.due_at, '9999'), j.created_at DESC LIMIT 300`,
    c.get('account').id,
  );
  return c.json(rows.map((row) => ({ ...jobView(row), client: row.org_name as string, ref: row.ref as string })));
});

/** The job, with only what the client chose to share. */
vendorPortal.get('/jobs/:id', async (c) => {
  const job = await jobForAccount(c.req.param('id'), c.get('account').id);
  if (!job) return c.json({ error: 'Job not found.' }, 404);
  const claim = (await get('SELECT * FROM claims WHERE id = ?', job.claim_id))!;
  const industry = industries[claim.industry] ?? industries.insurance;
  const shared = JSON.parse(job.shared_docs_json) as string[];
  const docs = shared.length ? await all(`SELECT id, filename FROM documents WHERE claim_id = ? AND id IN (${shared.map(() => '?').join(',')})`, claim.id, ...shared) : [];
  const reports = await all('SELECT id, filename, created_at FROM documents WHERE job_id = ? ORDER BY created_at', job.id);
  return c.json({
    ...jobView(job), client: job.org_name as string, clientLogo: (job.org_logo as string) || '',
    file: {
      ref: claim.ref as string, word: industry.words.file,
      person: { label: industry.fields.person.label, value: claim.claimant_name as string },
      subject: industry.fields.subject ? { label: industry.fields.subject.label, value: claim.vehicle_reg as string } : null,
    },
    documents: docs.map((d) => ({ id: d.id as string, filename: d.filename as string })),
    reports: reports.map((d) => ({ id: d.id as string, filename: d.filename as string, at: d.created_at as string })),
    word: vendorPack(claim.industry).word, directUploads: directToStorage(),
  });
});

vendorPortal.get('/jobs/:id/documents/:docId', async (c) => {
  const job = await jobForAccount(c.req.param('id'), c.get('account').id);
  if (!job) return c.json({ error: 'Job not found.' }, 404);
  const docId = c.req.param('docId');
  const doc = await get('SELECT * FROM documents WHERE id = ? AND claim_id = ?', docId, job.claim_id);
  const allowed = doc && ((JSON.parse(job.shared_docs_json) as string[]).includes(doc.id) || doc.job_id === job.id);
  if (!doc || !allowed) return c.json({ error: 'Document not found.' }, 404);
  const ref = (await get('SELECT ref FROM claims WHERE id = ?', job.claim_id))?.ref as string;
  await withOrg(job.org_id, () => audit(`${job.vendor_name} (vendor)`, 'Opened document', ref, doc.filename));
  return c.body(await streamFile(doc.id), 200, {
    'Content-Type': doc.mime, 'Content-Disposition': `attachment; filename="${String(doc.filename).replace(/[^\w.\- ]/g, '_')}"`, 'Cache-Control': 'private, no-store',
  });
});

const tell = async (job: Row, title: string, body = '') => {
  await withOrg(job.org_id, async () => {
    const claim = await get('SELECT assigned_to FROM claims WHERE id = ?', job.claim_id);
    await notify([job.created_by_id, claim?.assigned_to], { kind: 'document', title, body: body || undefined, claimId: job.claim_id });
  });
};

vendorPortal.post('/jobs/:id/:action', async (c) => {
  const action = c.req.param('action');
  if (action === 'reports') return addReports(c);
  const job = await jobForAccount(c.req.param('id'), c.get('account').id);
  if (!job) return c.json({ error: 'Job not found.' }, 404);
  if (job.vendor_status !== 'active') return c.json({ error: 'The client has paused work with you. Contact them.' }, 409);
  const body = z.object({ note: z.string().max(3000).default(''), amount: z.number().finite().min(0).max(1e9).optional() }).parse(await c.req.json().catch(() => ({})));
  const ref = (await get('SELECT ref FROM claims WHERE id = ?', job.claim_id))?.ref as string;
  const who = `${job.vendor_name} (vendor)`;
  const stamp = now();
  switch (action) {
    case 'accept':
      if (job.status !== 'sent') return c.json({ error: 'This job is no longer waiting for an answer.' }, 409);
      await run("UPDATE jobs SET status = 'accepted', accepted_at = ?, quote_amount = ?, vendor_note = ?, updated_at = ? WHERE id = ?", stamp, body.amount ?? null, body.note, stamp, job.id);
      await withOrg(job.org_id, () => audit(who, 'Vendor accepted the work', ref, `${job.service}${body.amount ? `, quoted ${body.amount.toLocaleString('en')}` : ''}`));
      await tell(job, `${job.vendor_name} accepted ${job.service} on ${ref}`, body.note);
      break;
    case 'decline':
      if (job.status !== 'sent') return c.json({ error: 'This job is no longer waiting for an answer.' }, 409);
      await run("UPDATE jobs SET status = 'declined', vendor_note = ?, updated_at = ? WHERE id = ?", body.note, stamp, job.id);
      await withOrg(job.org_id, () => audit(who, 'Vendor declined the work', ref, `${job.service}${body.note ? `: ${body.note}` : ''}`));
      await tell(job, `${job.vendor_name} declined ${job.service} on ${ref}`, body.note);
      break;
    case 'submit':
      if (!['accepted', 'in_progress'].includes(job.status)) return c.json({ error: 'Accept the job first.' }, 409);
      await run("UPDATE jobs SET status = 'submitted', submitted_at = ?, vendor_note = ?, updated_at = ? WHERE id = ?", stamp, body.note || job.vendor_note, stamp, job.id);
      await withOrg(job.org_id, () => audit(who, 'Vendor handed in the work', ref, job.service));
      await tell(job, `${job.vendor_name} handed in ${job.service} on ${ref}`, body.note);
      break;
    case 'invoice':
      if (!['accepted', 'in_progress', 'submitted', 'completed'].includes(job.status)) return c.json({ error: 'Accept the job first.' }, 409);
      if (['approved', 'paid'].includes(job.invoice_status)) return c.json({ error: 'Your invoice was already approved.' }, 409);
      if (!body.amount) return c.json({ error: 'Enter the amount.' }, 400);
      await run("UPDATE jobs SET invoice_amount = ?, invoice_note = ?, invoice_status = 'submitted', invoice_reason = '', updated_at = ? WHERE id = ?", body.amount, body.note, stamp, job.id);
      await withOrg(job.org_id, () => audit(who, 'Vendor sent an invoice', ref, `${job.service}: ${body.amount!.toLocaleString('en')}`));
      await tell(job, `${job.vendor_name} sent an invoice for ${job.service} on ${ref}`, `${body.amount.toLocaleString('en')}${body.note ? `. ${body.note}` : ''}`);
      break;
    default:
      return c.json({ error: 'Unknown action.' }, 404);
  }
  return c.json({ ok: true });
});

/** Reports go straight into the client's file, are read like any document, and are marked as this job's. */
async function addReports(c: Context<VEnv>) {
  const job = await jobForAccount(c.req.param('id')!, c.get('account').id);
  if (!job) return c.json({ error: 'Job not found.' }, 404);
  if (!['accepted', 'in_progress', 'submitted'].includes(job.status)) return c.json({ error: job.status === 'sent' ? 'Accept the job first.' : 'This job is closed.' }, 409);
  const claim = (await get('SELECT * FROM claims WHERE id = ?', job.claim_id))!;
  const { files } = await received(c, `vendor-${job.id}`);
  if (!files.length) return c.json({ error: 'Choose at least one file.' }, 400);
  const added: string[] = [];
  const rejected: string[] = [];
  await withOrg(job.org_id, async () => {
    for (const file of files.slice(0, 20)) {
      try {
        const doc = await addDocument(claim, file.name, await file.read(), 'vendor', `${job.vendor_name} (vendor)`);
        await run('UPDATE documents SET job_id = ? WHERE id = ?', job.id, doc.id);
        added.push(file.name);
      } catch (error) {
        if (!(error instanceof FileRejected)) throw error;
        rejected.push(error.message);
      }
    }
    if (added.length && job.status === 'accepted') await run("UPDATE jobs SET status = 'in_progress', updated_at = ? WHERE id = ?", now(), job.id);
  });
  if (added.length) startReading();
  return c.json({ added, rejected });
}
