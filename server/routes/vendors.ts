import { Hono } from 'hono';
import { z } from 'zod';
import { can } from '../access.ts';
import { all, audit, get, now, orgId, run } from '../db.ts';
import { actorName, requirePermission, visibleClaim, type Env } from '../http.ts';
import { industryOf } from '../industries.ts';
import { appUrl, sendSystemEmail } from '../notify.ts';
import { accountFor, jobView, OPEN_JOBS, vendorInvite, vendorPack, vendorStats } from '../vendors.ts';

/** The organisation's side of outside vendors: the directory, sending them work, invoices and ratings. */
export const vendors = new Hono<Env>();

const orgIndustry = async () => ((await get('SELECT industry FROM organisations WHERE id = ?', orgId()))?.industry as string) || 'insurance';
const orgName = async () => ((await get('SELECT name FROM organisations WHERE id = ?', orgId()))?.name as string) || 'ClaimsFlow';

const vendorView = async (row: Record<string, any>) => {
  const account = row.account_id ? await get('SELECT last_login_at, password_hash FROM vendor_accounts WHERE id = ?', row.account_id) : undefined;
  return {
    id: row.id as string, name: row.name as string, contact: row.contact as string, email: row.email as string, phone: row.phone as string,
    services: JSON.parse(row.services_json) as string[], regions: row.regions as string, status: row.status as 'active' | 'paused', note: row.note as string,
    joined: Boolean(account?.password_hash), lastLoginAt: (account?.last_login_at as string | null) ?? null, stats: await vendorStats(row.id),
  };
};

async function invite(account: Record<string, any>, vendorName: string) {
  const token = await vendorInvite(account.id);
  const link = `${appUrl()}/vendor/join/${token}`;
  const org = await orgName();
  const emailed = await sendSystemEmail(account.email, `${org} would like to send you work through ClaimsFlow`,
    `Hello ${vendorName},\n\n${org} has added you as a vendor. Choose a password to see the work they send you, add your reports and send invoices:\n${link}\n\nThe link works for 14 days.`)
    .then(() => true, () => false);
  return { link, emailed };
}

vendors.get('/vendors/pack', async (c) => c.json(vendorPack(await orgIndustry())));

vendors.get('/vendors', requirePermission('vendors.manage', 'jobs.assign'), async (c) => {
  const rows = await all('SELECT * FROM vendors WHERE org_id = ? ORDER BY status, name', orgId());
  return c.json(await Promise.all(rows.map(vendorView)));
});

const VendorInput = z.object({
  name: z.string().trim().min(2, 'Give the vendor a name.').max(160), contact: z.string().trim().max(120).default(''),
  email: z.string().trim().email('Enter their email address.'), phone: z.string().trim().max(40).default(''),
  services: z.array(z.string().trim().min(1).max(80)).min(1, 'Choose at least one service.').max(20), regions: z.string().max(300).default(''), note: z.string().max(1000).default(''),
});

vendors.post('/vendors', requirePermission('vendors.manage'), async (c) => {
  const body = VendorInput.parse(await c.req.json());
  const email = body.email.toLowerCase();
  if (await get('SELECT 1 AS x FROM vendors WHERE org_id = ? AND email = ?', orgId(), email)) return c.json({ error: 'A vendor with that email is already in your list.' }, 409);
  const account = await accountFor(email, body.contact || body.name);
  const id = crypto.randomUUID();
  await run('INSERT INTO vendors (id, org_id, account_id, name, contact, email, phone, services_json, regions, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, orgId(), account.id, body.name, body.contact, email, body.phone, JSON.stringify(body.services), body.regions, body.note, actorName(c), now());
  await audit(actorName(c), 'Added a vendor', null, `${body.name} (${body.services.join(', ')})`, 'vendor');
  // Someone who already works through ClaimsFlow for another client simply sees the new work; others get a link.
  const sent = account.password_hash ? { link: null, emailed: false } : await invite(account, body.contact || body.name);
  return c.json({ ...(await vendorView((await get('SELECT * FROM vendors WHERE id = ?', id))!)), inviteLink: sent.link, emailed: sent.emailed }, 201);
});

vendors.patch('/vendors/:id', requirePermission('vendors.manage'), async (c) => {
  const row = await get('SELECT * FROM vendors WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Vendor not found.' }, 404);
  const body = VendorInput.omit({ email: true }).partial().extend({ status: z.enum(['active', 'paused']).optional() }).parse(await c.req.json());
  const next = { ...row, ...Object.fromEntries(Object.entries({ name: body.name, contact: body.contact, phone: body.phone, regions: body.regions, note: body.note, status: body.status }).filter(([, v]) => v !== undefined)) };
  await run('UPDATE vendors SET name = ?, contact = ?, phone = ?, services_json = ?, regions = ?, note = ?, status = ? WHERE id = ?',
    next.name, next.contact, next.phone, body.services ? JSON.stringify(body.services) : row.services_json, next.regions, next.note, next.status, row.id);
  await audit(actorName(c), body.status === 'paused' ? 'Paused a vendor' : body.status === 'active' && row.status === 'paused' ? 'Reactivated a vendor' : 'Changed a vendor', null, next.name, 'vendor');
  return c.json(await vendorView((await get('SELECT * FROM vendors WHERE id = ?', row.id))!));
});

vendors.post('/vendors/:id/invite', requirePermission('vendors.manage'), async (c) => {
  const row = await get('SELECT * FROM vendors WHERE id = ? AND org_id = ?', c.req.param('id'), orgId());
  if (!row) return c.json({ error: 'Vendor not found.' }, 404);
  const account = await get('SELECT * FROM vendor_accounts WHERE id = ?', row.account_id);
  if (!account) return c.json({ error: 'Vendor not found.' }, 404);
  if (account.password_hash) return c.json({ error: 'They have already joined. They sign in at the vendor page.' }, 409);
  return c.json(await invite(account, row.contact || row.name));
});

// ---- Jobs on a file ----
vendors.get('/claims/:id/jobs', async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const access = c.get('access');
  const jobs = await all('SELECT j.*, v.name AS vendor_name FROM jobs j JOIN vendors v ON v.id = j.vendor_id WHERE j.claim_id = ? ORDER BY j.created_at DESC', claim.id);
  const reports = await all("SELECT id, filename, job_id, created_at FROM documents WHERE claim_id = ? AND job_id IS NOT NULL ORDER BY created_at", claim.id);
  return c.json({
    pack: vendorPack(industryOf(claim).id),
    jobs: jobs.map((row) => ({ ...jobView(row), reports: reports.filter((r) => r.job_id === row.id).map((r) => ({ id: r.id as string, filename: r.filename as string, at: r.created_at as string })) })),
    vendors: can(access, 'jobs.assign')
      ? (await all("SELECT id, name, services_json FROM vendors WHERE org_id = ? AND status = 'active' ORDER BY name", orgId())).map((v) => ({ id: v.id as string, name: v.name as string, services: JSON.parse(v.services_json) as string[] }))
      : [],
    documents: (await all('SELECT id, filename, doc_type FROM documents WHERE claim_id = ? AND job_id IS NULL ORDER BY created_at', claim.id)).map((d) => ({ id: d.id as string, filename: d.filename as string })),
    me: { canAssign: can(access, 'jobs.assign') },
  });
});

vendors.post('/claims/:id/jobs', requirePermission('jobs.assign'), async (c) => {
  const claim = await visibleClaim(c, c.req.param('id'));
  if (!claim) return c.json({ error: 'File not found.' }, 404);
  const body = z.object({
    vendorId: z.string(), service: z.string().trim().min(1, 'Choose the service.').max(80), instructions: z.string().max(5000).default(''),
    dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null), sharedDocs: z.array(z.string()).max(100).default([]),
  }).parse(await c.req.json());
  const vendor = await get("SELECT * FROM vendors WHERE id = ? AND org_id = ? AND status = 'active'", body.vendorId, orgId());
  if (!vendor) return c.json({ error: 'Choose an active vendor.' }, 400);
  const docs = body.sharedDocs.length ? await all(`SELECT id FROM documents WHERE claim_id = ? AND id IN (${body.sharedDocs.map(() => '?').join(',')})`, claim.id, ...body.sharedDocs) : [];
  const id = crypto.randomUUID();
  const stamp = now();
  await run(
    `INSERT INTO jobs (id, org_id, claim_id, vendor_id, service, instructions, due_at, status, shared_docs_json, created_by, created_by_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?)`,
    id, orgId(), claim.id, vendor.id, body.service, body.instructions, body.dueAt ? `${body.dueAt}T17:00:00.000Z` : null, JSON.stringify(docs.map((d) => d.id)),
    actorName(c), c.get('user').id, stamp, stamp,
  );
  await audit(actorName(c), 'Sent work to a vendor', claim.ref, `${vendor.name}: ${body.service}${docs.length ? `, ${docs.length} document${docs.length === 1 ? '' : 's'} shared` : ''}`, 'file');
  const org = await orgName();
  void sendSystemEmail(vendor.email, `New work from ${org}: ${body.service} for ${claim.ref}`,
    `${org} has sent you work.\n\nService: ${body.service}${body.dueAt ? `\nNeeded by: ${body.dueAt}` : ''}\n\n${body.instructions}\n\nSee it, accept it and add your report here:\n${appUrl()}/vendor`).catch(() => undefined);
  return c.json(jobView((await get('SELECT j.*, v.name AS vendor_name FROM jobs j JOIN vendors v ON v.id = j.vendor_id WHERE j.id = ?', id))!), 201);
});

const jobInOrg = async (c: Parameters<typeof visibleClaim>[0], id: string) => {
  const job = await get('SELECT j.*, v.name AS vendor_name, v.email AS vendor_email FROM jobs j JOIN vendors v ON v.id = j.vendor_id WHERE j.id = ? AND j.org_id = ?', id, orgId());
  const claim = job ? await visibleClaim(c, job.claim_id) : undefined;
  return job && claim ? { job, claim } : null;
};

vendors.post('/jobs/:id/:action', requirePermission('jobs.assign'), async (c) => {
  const found = await jobInOrg(c, c.req.param('id')!);
  if (!found) return c.json({ error: 'Job not found.' }, 404);
  const { job, claim } = found;
  const action = c.req.param('action');
  const body = z.object({ rating: z.number().int().min(1).max(5).optional(), note: z.string().max(2000).default('') }).parse(await c.req.json().catch(() => ({})));
  const stamp = now();
  let label = '';
  switch (action) {
    case 'cancel':
      if (!OPEN_JOBS.includes(job.status)) return c.json({ error: 'This job is already finished.' }, 409);
      await run("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ?", stamp, job.id);
      label = 'Cancelled vendor work';
      void sendSystemEmail(job.vendor_email, `Cancelled: ${job.service} for ${claim.ref}`, `This job was cancelled.${body.note ? `\n\n${body.note}` : ''}`).catch(() => undefined);
      break;
    case 'complete':
      if (!['submitted', 'in_progress', 'accepted'].includes(job.status)) return c.json({ error: 'Only accepted work can be completed.' }, 409);
      if (!body.rating) return c.json({ error: 'Rate the work from 1 to 5.' }, 400);
      await run("UPDATE jobs SET status = 'completed', rating = ?, rating_note = ?, completed_at = ?, updated_at = ? WHERE id = ?", body.rating, body.note, stamp, stamp, job.id);
      label = `Completed vendor work, rated ${body.rating} of 5`;
      break;
    case 'approve-invoice':
    case 'reject-invoice':
    case 'paid':
      if (action === 'paid' ? job.invoice_status !== 'approved' : job.invoice_status !== 'submitted') return c.json({ error: action === 'paid' ? 'Approve the invoice first.' : 'There is no invoice waiting.' }, 409);
      if (action === 'reject-invoice' && !body.note.trim()) return c.json({ error: 'Say why, so they can correct it.' }, 400);
      await run('UPDATE jobs SET invoice_status = ?, invoice_reason = ?, updated_at = ? WHERE id = ?',
        action === 'approve-invoice' ? 'approved' : action === 'paid' ? 'paid' : 'rejected', action === 'reject-invoice' ? body.note : job.invoice_reason, stamp, job.id);
      label = action === 'approve-invoice' ? `Approved a vendor invoice of ${Number(job.invoice_amount).toLocaleString('en')}` : action === 'paid' ? 'Marked a vendor invoice paid' : 'Sent a vendor invoice back';
      void sendSystemEmail(job.vendor_email, `Invoice ${action === 'reject-invoice' ? 'sent back' : action === 'paid' ? 'paid' : 'approved'}: ${job.service} for ${claim.ref}`,
        action === 'reject-invoice' ? `Please correct and send it again:\n\n${body.note}\n\n${appUrl()}/vendor` : `Your invoice of ${Number(job.invoice_amount).toLocaleString('en')} was ${action === 'paid' ? 'paid' : 'approved'}.`).catch(() => undefined);
      break;
    default:
      return c.json({ error: 'Unknown action.' }, 404);
  }
  await audit(actorName(c), label, claim.ref, `${job.vendor_name}: ${job.service}${body.note ? `. ${body.note}` : ''}`, 'file');
  return c.json(jobView((await get('SELECT j.*, v.name AS vendor_name FROM jobs j JOIN vendors v ON v.id = j.vendor_id WHERE j.id = ?', job.id))!));
});
