import { Hono, type Context } from 'hono';
import { recordError } from './platform.ts';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';
import { z } from 'zod';
import { accessFor, canSeeClaim } from './access.ts';
import { checklistFor, createClaim, currentIndustry } from './claims.ts';
import { industryOf, industryView } from './industries.ts';
import { config } from './config.ts';
import { all, audit, count, DEFAULT_ORG, get, now, orgId, run, withOrg, type Row } from './db.ts';
import { addDocument, checkUpload, FileRejected, startReading } from './pipeline.ts';
import { directToStorage, received, uploadToken } from './uploads.ts';
import { later } from './background.ts';
import {
  acceptInvitation, checkPassword, clearFailures, createInvitation, createTicket, endAllSessions, endSession, endTicket, ensureFirstManager, invitationFor, isLockedOut,
  noteAttempt, noteFailure, recentAttempts, startSession, ticketUser, userForSession, type SessionMeta,
} from './auth.ts';
import { appUrl, sendSystemEmail } from './notify.ts';
import { finish, provider, providers, SsoProblem, startUrl } from './sso.ts';
import { checkCode, useRecoveryCode } from './totp.ts';
import { COOKIE, requireUser, type Env } from './http.ts';
import { recordUpload } from './intake.ts';
import { admin } from './routes/admin.ts';
import { files, useUploads } from './routes/files.ts';
import { meView, people } from './routes/people.ts';
import { work } from './routes/work.ts';
import { collab } from './routes/collab.ts';
import { commercial } from './routes/commercial.ts';
import { billing, platform } from './routes/platform.ts';
import { vendorPortal } from './routes/vendorPortal.ts';
import { vendors } from './routes/vendors.ts';
import { jobForAccount, VENDOR_COOKIE, vendorForSession } from './vendors.ts';
import { commercialSettings, packFor } from './commercial.ts';
import { answerOffer, clientOffer, OfferProblem } from './offers.ts';
import { org } from './routes/org.ts';
import { v1 } from './routes/v1.ts';

export const app = new Hono<Env>();

const password = z.string().min(10, 'Use at least 10 characters.').max(200);

// The first manager is created on the first request each copy of the app handles, once the database is reachable.
app.use('/api/*', async (_c, next) => {
  await ensureFirstManager();
  await next();
});

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'SAMEORIGIN');
  c.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
  if (config.secureCookies) c.header('Strict-Transport-Security', 'max-age=31536000');
});

// The proxy in front may change the scheme, so compare hosts.
const sameSite = csrf({ origin: (origin, c) => {
  try { return new URL(origin).host === c.req.header('host'); } catch { return false; }
} });
// The API for other systems authenticates with a key in a header, not a cookie, so a cross-site page cannot ride on it.
app.use('/api/*', (c, next) => (c.req.path.startsWith('/api/v1/') ? next() : sameSite(c, next)));
app.use('/api/*', bodyLimit({ maxSize: 26 * 1024 * 1024 * 10, onError: (c) => c.json({ error: 'Too much was uploaded at once.' }, 413) }));

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  if (error instanceof z.ZodError) return c.json({ error: error.issues[0]?.message ?? 'Check what you entered.' }, 400);
  if (error instanceof FileRejected) return c.json({ error: error.message }, 400);
  console.error(error);
  void recordError(`${c.req.method} ${c.req.routePath || c.req.path}`, (error as Error)?.message ?? String(error), orgId());
  return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
});

app.get('/api/health', (c) => c.json({ ok: true }));

const clientIp = (c: Context) => (c.req.header('x-forwarded-for') ?? '').split(',')[0].trim();
const signIn = async (c: Context, user: Row, method: SessionMeta['method'] = 'password') => {
  const token = await startSession(user.id, { userAgent: c.req.header('user-agent'), ip: clientIp(c), method });
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: config.secureCookies, path: '/', maxAge: 7 * 86400 });
  await run('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);
  return meView(await accessFor(user));
};

app.post('/api/login', async (c) => {
  const body = z.object({ email: z.string(), password: z.string() }).parse(await c.req.json());
  const email = body.email.toLowerCase().trim();
  const ip = (c.req.header('x-forwarded-for') ?? '').split(',')[0].trim();
  const key = `${email}|${ip}`;
  if (await isLockedOut(key)) return c.json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);
  const user = await get(
    "SELECT u.* FROM users u JOIN organisations o ON o.id = u.org_id WHERE u.email = ? AND u.active = 1 AND (o.status = 'active' OR u.platform_admin = 1)",
    email,
  );
  if (!user || !(await checkPassword(body.password, user.password_hash))) {
    await noteFailure(key);
    const known = await get('SELECT org_id FROM users WHERE email = ?', email);
    await withOrg(known?.org_id ?? DEFAULT_ORG, () => audit(email.slice(0, 120), 'Failed sign-in', null, '', 'person'));
    return c.json({ error: 'That email and password do not match.' }, 401);
  }
  await clearFailures(key);
  // With an authenticator app set up, the password alone is not enough.
  if (user.totp_enabled) return c.json({ needsCode: true, ticket: await createTicket(user.id, 'password') });
  const me = await signIn(c, user);
  await withOrg(user.org_id, () => audit(user.name, 'Signed in', null, '', 'person'), user.id);
  return c.json(me);
});

/** The second step: a code from the authenticator app, or one of the recovery codes. */
app.post('/api/login/code', async (c) => {
  const body = z.object({ ticket: z.string().min(10).max(100), code: z.string().min(6).max(20) }).parse(await c.req.json());
  const user = await ticketUser(body.ticket);
  if (!user) return c.json({ error: 'That sign-in has expired. Start again with your password.', restart: true }, 401);
  let how = 'Signed in with a code';
  if (!checkCode(user.totp_secret, body.code)) {
    const left = useRecoveryCode(JSON.parse(user.recovery_json || '[]'), body.code);
    if (!left) {
      await withOrg(user.org_id, () => audit(user.name, 'Wrong sign-in code', null, '', 'person'), user.id);
      return c.json({ error: 'That code is not right. Codes change every 30 seconds.' }, 401);
    }
    await run('UPDATE users SET recovery_json = ? WHERE id = ?', JSON.stringify(left), user.id);
    how = `Signed in with a recovery code (${left.length} left)`;
  }
  await endTicket(body.ticket);
  const me = await signIn(c, (await get('SELECT * FROM users WHERE id = ?', user.id))!, 'code');
  await withOrg(user.org_id, () => audit(user.name, how, null, '', 'person'), user.id);
  return c.json(me);
});

/** Always answers the same way, so it cannot be used to find out who has an account. */
app.post('/api/password/forgot', async (c) => {
  const { email } = z.object({ email: z.string().max(200) }).parse(await c.req.json());
  const address = email.toLowerCase().trim();
  const key = `forgot:${address}|${clientIp(c)}`;
  const answer = { ok: true, message: 'If that address has an account, a link to choose a new password is on its way. It works for one hour.' };
  if ((await recentAttempts(key, 3_600_000)) >= 3) return c.json(answer);
  await noteAttempt(key);
  const user = await get("SELECT u.* FROM users u JOIN organisations o ON o.id = u.org_id WHERE u.email = ? AND u.active = 1 AND o.status = 'active'", address);
  if (user) {
    later(withOrg(user.org_id, async () => {
      const token = await createInvitation(user.id, 'reset');
      const text = [`Hello ${user.name.split(' ')[0]},`, '', 'Someone asked to reset your ClaimsFlow password. Choose a new one here. The link works once, for one hour:',
        `${appUrl()}/reset/${token}`, '', 'If it was not you, ignore this email: your password stays as it is.'].join('\n');
      await sendSystemEmail(user.email, 'Reset your ClaimsFlow password', text);
      await audit(user.name, 'Asked for a password reset link', null, '', 'person');
    }, user.id));
  }
  return c.json(answer);
});

// ---- Google and Microsoft sign-in ----
const SSO_COOKIE = 'claimsflow_sso';
app.get('/api/sso/providers', (c) => c.json(providers().map((p) => ({ id: p.id, label: p.label }))));
app.get('/api/sso/:provider/start', (c) => {
  const p = provider(c.req.param('provider'));
  if (!p) return c.json({ error: 'That sign-in is not set up.' }, 404);
  const { url, remember } = startUrl(p);
  setCookie(c, SSO_COOKIE, remember, { httpOnly: true, sameSite: 'Lax', secure: config.secureCookies, path: '/api/sso', maxAge: 600 });
  return c.redirect(url);
});
app.get('/api/sso/:provider/callback', async (c) => {
  const p = provider(c.req.param('provider'));
  const back = (problem: string) => c.redirect(`${appUrl()}/?sso_error=${encodeURIComponent(problem)}`);
  if (!p) return back('That sign-in is not set up.');
  const remembered = getCookie(c, SSO_COOKIE);
  deleteCookie(c, SSO_COOKIE, { path: '/api/sso' });
  let email: string;
  try {
    email = await finish(p, c.req.query(), remembered);
  } catch (error) {
    return back(error instanceof SsoProblem ? error.message : 'Sign-in failed. Try again.');
  }
  const user = await get("SELECT u.* FROM users u JOIN organisations o ON o.id = u.org_id WHERE u.email = ? AND u.active = 1 AND (o.status = 'active' OR u.platform_admin = 1)", email);
  if (!user) return back(`${email} does not have a ClaimsFlow account. Ask your manager to add you.`);
  await signIn(c, user, p.id);
  await withOrg(user.org_id, () => audit(user.name, `Signed in with ${p.label}`, null, '', 'person'), user.id);
  return c.redirect(`${appUrl()}/`);
});

// ---- Invitations: the one-time link a new person uses to choose their password. ----
app.get('/api/invite/:token', async (c) => {
  const user = await invitationFor(c.req.param('token'));
  if (!user) return c.json({ error: 'This link has expired or was already used. Ask whoever added you for a new one.' }, 404);
  const org = await get('SELECT name FROM organisations WHERE id = ?', user.org_id);
  return c.json({ name: user.name, email: user.email, organisation: org?.name ?? '', kind: user.invite_kind ?? 'invite' });
});

app.post('/api/invite/:token', async (c) => {
  const body = z.object({ password }).parse(await c.req.json());
  const user = await acceptInvitation(c.req.param('token'), body.password);
  if (!user) return c.json({ error: 'This link has expired or was already used. Ask whoever added you for a new one.' }, 404);
  const reset = user.invite_kind === 'reset';
  // A new password signs every other device out.
  if (reset) await endAllSessions(user.id);
  await withOrg(user.org_id, () => audit(user.name, reset ? 'Reset their password from an emailed link' : 'Accepted invitation and chose a password', null, '', 'person'), user.id);
  if (user.totp_enabled) return c.json({ needsCode: true, ticket: await createTicket(user.id, 'invite') });
  return c.json(await signIn(c, (await get('SELECT * FROM users WHERE id = ?', user.id))!, 'invite'));
});

app.post('/api/logout', async (c) => {
  const token = getCookie(c, COOKIE);
  if (token) await endSession(token);
  deleteCookie(c, COOKIE, { path: '/' });
  return c.json({ ok: true });
});

// ---- The upload link for brokers and claimants. It needs no sign-in, so it shows only the reference and the checklist. ----
const portalByToken = (token: string | undefined) => get('SELECT * FROM claims WHERE portal_token = ? AND handed_over_at IS NULL', token);
const portalClaim = (c: Context) => portalByToken(c.req.param('token'));
const portalView = async (claim: Row) => ({
  industry: industryView(industryOf(claim)),
  brand: await get('SELECT name, logo, brand_color AS color FROM organisations WHERE id = ?', claim.org_id),
  ref: claim.ref,
  testOnly: config.freeAiPlan,
  directUploads: directToStorage(),
  checklist: (await checklistFor(claim)).map((item) => ({ label: item.label, required: item.required, received: item.documentIds.length > 0 })),
  // The review counts as reading, because it works out the type of claim and so the checklist.
  reading: (await count("SELECT COUNT(*) AS n FROM documents WHERE claim_id = ? AND status IN ('queued','reading')", claim.id)) + (claim.analysis_status === 'running' ? 1 : 0),
  received: await count('SELECT COUNT(*) AS n FROM documents WHERE claim_id = ?', claim.id),
  offer: await portalOffer(claim),
});

/** The latest offer the client was sent, with the rounds before it. Never cost, margin or internal checks. */
async function portalOffer(claim: Row) {
  const rows = await all("SELECT * FROM offers WHERE claim_id = ? AND sent_at IS NOT NULL ORDER BY round DESC", claim.id);
  if (!rows.length) return null;
  const pack = packFor(industryOf(claim));
  const { currency } = await commercialSettings(industryOf(claim).id);
  return {
    name: pack.offer, total: pack.total, client: pack.client, currency,
    current: clientOffer(rows[0]),
    earlier: rows.slice(1).map((row) => ({ round: Number(row.round), total: Number(row.total), response: row.response as string | null, clientAmount: row.client_amount == null ? null : Number(row.client_amount), sentAt: row.sent_at as string })),
  };
}

app.get('/api/portal/:token', async (c) => {
  const claim = await portalClaim(c);
  return claim ? c.json(await withOrg(claim.org_id, () => portalView(claim))) : c.json({ error: 'This link is no longer active. Ask the team that sent it for a new one.' }, 404);
});

const overLimit = (name: string) => `${name} was not added, because the upload limit was reached. Contact the team that sent you the link.`;
const publicUploadsLeftToday = async () =>
  config.maxPublicDocumentsPerDay - (await count("SELECT COUNT(*) AS n FROM documents WHERE origin = 'portal' AND created_at > ?", new Date(Date.now() - 864e5).toISOString()));
const portalRoom = async (claim: Row) =>
  Math.min(config.maxPortalDocuments - (await count('SELECT COUNT(*) AS n FROM documents WHERE claim_id = ?', claim.id)), await publicUploadsLeftToday());

/** Where a claim's files wait in the Blob store before they are checked. See uploads.ts. */
const portalScope = (claim: Row) => `portal-${claim.portal_token}`;

async function takeUploads(c: Context, claim: Row, scope: string, origin: string, actor: string, limit = Infinity) {
  const { files } = await received(c, scope);
  if (!files.length) return c.json({ error: 'Choose at least one file.' }, 400);
  const added: string[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    if (added.length >= limit) {
      await file.discard();
      rejected.push(overLimit(file.name));
      continue;
    }
    try {
      await addDocument(claim, file.name, await file.read(), origin, actor);
      added.push(file.name);
    } catch (error) {
      if (!(error instanceof FileRejected)) throw error;
      rejected.push(error.message);
    }
  }
  if (added.length) startReading();
  if (origin === 'portal') await recordUpload(claim, 'portal', added);
  return c.json({ added, rejected });
}
useUploads(takeUploads);

app.post('/api/portal/:token/documents', async (c) => {
  const claim = await portalClaim(c);
  if (!claim) return c.json({ error: 'This link is no longer active. Ask the team that sent it for a new one.' }, 404);
  const room = await portalRoom(claim);
  if (room <= 0) return c.json({ error: 'The upload limit has been reached. Try again later, or contact the team that sent you the link.' }, 429);
  return withOrg(claim.org_id, () => takeUploads(c, claim, portalScope(claim), 'portal', 'Upload link', room));
});

app.post('/api/portal/:token/offer', async (c) => {
  const claim = await portalClaim(c);
  if (!claim) return c.json({ error: 'This link is no longer active. Ask the team that sent it for a new one.' }, 404);
  const body = z.object({
    response: z.enum(['accepted', 'declined', 'countered']), amount: z.number().finite().min(0).max(1e12).optional(),
    note: z.string().max(2000).default(''), name: z.string().trim().min(2, 'Type your full name.').max(200),
  }).parse(await c.req.json());
  return withOrg(claim.org_id, async () => {
    try {
      await answerOffer(claim, body, 'client');
      return c.json(await portalView(claim));
    } catch (error) {
      if (error instanceof OfferProblem) return c.json({ error: error.message }, 409);
      throw error;
    }
  });
});

// ---- The public page where a client starts their own claim. Anyone can reach it, so it has limits. ----
const SELF_SERVICE = 'Client self-service';
const CLAIMS_PER_HOUR_PER_ADDRESS = 5;
const CLAIMS_PER_DAY = 100;
const PUBLIC_SCOPE = 'public';
const addressOf = (c: Context) => (c.req.header('x-forwarded-for') ?? 'unknown').split(',')[0].trim();

/** Why a new public claim cannot start now, or an empty string when it can. */
async function publicStartRefused(c: Context): Promise<string> {
  const starts = await recentAttempts(`start:${addressOf(c)}`, 3600_000);
  const today = await count('SELECT COUNT(*) AS n FROM claims WHERE created_by = ? AND created_at > ?', SELF_SERVICE, new Date(Date.now() - 864e5).toISOString());
  const room = Math.min(config.maxPortalDocuments, await publicUploadsLeftToday());
  return starts >= CLAIMS_PER_HOUR_PER_ADDRESS || today >= CLAIMS_PER_DAY || room <= 0
    ? 'Too many uploads have been started. Try again later, or contact the team directly.'
    : '';
}

/** The public form belongs to one organisation, chosen by ?org=CODE. Without one it is the first organisation's. */
const publicOrg = async (c: Context) => {
  const code = (c.req.query('org') ?? '').toUpperCase();
  const org = code ? await get("SELECT id FROM organisations WHERE code = ? AND status = 'active'", code) : undefined;
  return (org?.id as string | undefined) ?? DEFAULT_ORG;
};

app.get('/api/public/claim-form', async (c) => withOrg(await publicOrg(c), async () =>
  c.json({ industry: industryView(await currentIndustry()), testOnly: config.freeAiPlan, directUploads: directToStorage() })));

// On Vercel the browser uploads each file straight to storage. This hands out a token for one file, to whoever may add it.
const UPLOAD_TOKENS_PER_HOUR_PER_ADDRESS = 120;
app.post('/api/uploads', (c) =>
  uploadToken(c, async (scope) => {
    if (scope === PUBLIC_SCOPE || scope.startsWith('portal-')) {
      // Each token lets someone put up to 25 MB in storage, so people without an account get only so many.
      const key = `upload-token:${addressOf(c)}`;
      if ((await recentAttempts(key, 3600_000)) >= UPLOAD_TOKENS_PER_HOUR_PER_ADDRESS) return false;
      await noteAttempt(key);
    }
    if (scope === PUBLIC_SCOPE) return !(await publicStartRefused(c));
    if (scope.startsWith('portal-')) {
      const claim = await portalByToken(scope.slice('portal-'.length));
      return Boolean(claim && (await portalRoom(claim)) > 0);
    }
    if (scope.startsWith('vendor-')) {
      const account = await vendorForSession(getCookie(c, VENDOR_COOKIE));
      const job = account ? await jobForAccount(scope.slice('vendor-'.length), account.id) : undefined;
      return Boolean(job && ['accepted', 'in_progress', 'submitted'].includes(job.status));
    }
    if (scope.startsWith('claim-')) {
      const user = await userForSession(getCookie(c, COOKIE));
      if (!user) return false;
      const access = await accessFor(user);
      return access.permissions.has('documents.upload') && (await canSeeClaim(access, scope.slice('claim-'.length)));
    }
    return false;
  }),
);

// Clients only upload. The AI takes the claim's details from the documents, and the claim exists only once a usable file has arrived.
app.post('/api/public/claims', async (c) => withOrg(await publicOrg(c), () => startPublicClaim(c)));

async function startPublicClaim(c: Context) {
  const { fields, files } = await received(c, PUBLIC_SCOPE);
  const discardAll = () => Promise.all(files.map((file) => file.discard()));
  if (fields.website) {
    await discardAll();
    return c.json({ error: 'Something went wrong. Try again.' }, 400);
  }
  if (fields.consent !== 'true') {
    await discardAll();
    return c.json({ error: 'Please tick the box so we can process your documents.' }, 400);
  }
  if (!files.length) return c.json({ error: 'Choose at least one file.' }, 400);

  const refused = await publicStartRefused(c);
  if (refused) {
    await discardAll();
    return c.json({ error: refused }, 429);
  }
  const room = Math.min(config.maxPortalDocuments, await publicUploadsLeftToday());

  const usable: { name: string; data: Buffer }[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    if (usable.length >= room) {
      await file.discard();
      rejected.push(overLimit(file.name));
      continue;
    }
    const data = await file.read();
    try {
      checkUpload(file.name, data);
      usable.push({ name: file.name, data });
    } catch (error) {
      if (!(error instanceof FileRejected)) throw error;
      rejected.push(error.message);
    }
  }
  if (!usable.length) return c.json({ error: rejected.join(' ') }, 400);

  await noteAttempt(`start:${addressOf(c)}`);
  const claim = await createClaim({ source: SELF_SERVICE }, SELF_SERVICE);
  for (const { name, data } of usable) await addDocument(claim, name, data, 'portal', 'Upload link');
  startReading();
  await recordUpload(claim, 'public', usable.map((file) => file.name));
  return c.json({ token: claim.portal_token, rejected }, 201);
}

// ---- Everything below needs a signed-in member of staff, and runs inside their organisation. ----
// Other systems, with an API key instead of a session.
app.route('/api/v1', v1);
app.route('/api/vendor', vendorPortal);

/** The name, logo and colour on the sign-in and client pages, before anyone signs in. */
app.get('/api/brand', async (c) => {
  const code = (c.req.query('org') ?? '').toUpperCase();
  const row = code ? await get("SELECT name, logo, brand_color FROM organisations WHERE code = ? AND status = 'active'", code) : undefined;
  return c.json(row ? { name: row.name, logo: row.logo, color: row.brand_color } : { name: '', logo: '', color: '' }, 200, { 'Cache-Control': 'public, max-age=300' });
});

const staff = new Hono<Env>();
staff.use('*', requireUser);
staff.route('/', people);
staff.route('/', files);
staff.route('/', work);
staff.route('/', admin);
staff.route('/', collab);
staff.route('/', commercial);
staff.route('/', platform);
staff.route('/', billing);
staff.route('/', vendors);
staff.route('/', org);

// ---- Scheduled work. Vercel (daily on Hobby) or an outside scheduler calls this, with CRON_SECRET as a bearer token. ----
app.get('/api/cron/tick', async (c) => {
  if (!config.cronSecret) {
    if (config.onVercel) return c.json({ error: 'Set CRON_SECRET in the Vercel project settings.' }, 503);
  } else if (c.req.header('authorization') !== `Bearer ${config.cronSecret}`) {
    return c.json({ error: 'Not allowed.' }, 401);
  }
  const { tick } = await import('./tick.ts');
  // Outside schedulers such as cron-job.org stop waiting after about 30 seconds, so reply at once and work on after.
  // ?wait=1 waits for the result instead.
  if (!c.req.query('wait')) {
    later(tick());
    return c.json({ ok: true, started: true }, 202);
  }
  const problems = await tick();
  return c.json({ ok: !problems.length, problems });
});

app.route('/api', staff);
app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404));
