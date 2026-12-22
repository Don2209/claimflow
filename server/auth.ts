import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { all, audit, count, DEFAULT_ORG, get, now, run, withOrg, type Row } from './db.ts';

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;
const SESSION_DAYS = 7;
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(password, salt, 64)).toString('hex')}`;
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  const actual = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

export type SessionMeta = { userAgent?: string; ip?: string; method?: 'password' | 'code' | 'google' | 'microsoft' | 'invite' };
export async function startSession(userId: string, meta: SessionMeta = {}): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await run('INSERT INTO sessions (token_hash, user_id, expires_at, id, created_at, last_seen_at, user_agent, ip, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    hashToken(token), userId, expires, randomBytes(8).toString('hex'), now(), now(), (meta.userAgent ?? '').slice(0, 300), (meta.ip ?? '').slice(0, 60), meta.method ?? 'password');
  await run('DELETE FROM sessions WHERE expires_at < ?', now());
  return token;
}

export const endSession = (token: string) => run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
export const endAllSessions = (userId: string) => run('DELETE FROM sessions WHERE user_id = ?', userId);

export async function userForSession(token: string | undefined): Promise<Row | undefined> {
  if (!token) return undefined;
  // A suspended organisation's people cannot sign in; the platform's own admins still can.
  const user = await get(
    `SELECT u.*, s.id AS session_id, s.last_seen_at AS session_seen, s.support_org, s.support_grant FROM sessions s JOIN users u ON u.id = s.user_id JOIN organisations o ON o.id = u.org_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1 AND (o.status = 'active' OR u.platform_admin = 1)`,
    hashToken(token), now(),
  );
  // Noted at most every five minutes, so the session list says roughly when each device was last used.
  if (user && (!user.session_seen || Date.now() - new Date(user.session_seen).getTime() > 5 * 60_000)) {
    await run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now(), hashToken(token));
  }
  return user;
}

// ---- Two-step sign-in: after the password, a short-lived ticket waits for the code. ----
export async function createTicket(userId: string, method: string): Promise<string> {
  const token = randomBytes(24).toString('base64url');
  await run('DELETE FROM login_tickets WHERE expires_at < ?', now());
  await run('INSERT INTO login_tickets (token_hash, user_id, method, expires_at) VALUES (?, ?, ?, ?)', hashToken(token), userId, method, new Date(Date.now() + 5 * 60_000).toISOString());
  return token;
}
/** The person a ticket belongs to, counting the try. After five wrong codes the ticket is gone. */
export async function ticketUser(token: string): Promise<Row | undefined> {
  const ticket = await get('SELECT * FROM login_tickets WHERE token_hash = ? AND expires_at > ?', hashToken(token), now());
  if (!ticket) return undefined;
  if (Number(ticket.tries) >= 5) {
    await run('DELETE FROM login_tickets WHERE token_hash = ?', ticket.token_hash);
    return undefined;
  }
  await run('UPDATE login_tickets SET tries = tries + 1 WHERE token_hash = ?', ticket.token_hash);
  return get('SELECT u.*, ? AS ticket_method FROM users u WHERE u.id = ? AND u.active = 1', ticket.method, ticket.user_id);
}
export const endTicket = (token: string) => run('DELETE FROM login_tickets WHERE token_hash = ?', hashToken(token));

// Kept in the database, because each request can reach a different copy of the app.
const WINDOW = 15 * 60 * 1000;
const since = (ms: number) => new Date(Date.now() - ms).toISOString();
export const recentAttempts = (key: string, withinMs: number) => count('SELECT COUNT(*) AS n FROM attempts WHERE key = ? AND at > ?', key, since(withinMs));
export const noteAttempt = (key: string) => run('INSERT INTO attempts (key, at) VALUES (?, ?)', key, now());
export const forgetOldAttempts = () => run('DELETE FROM attempts WHERE at < ?', since(864e5));

export const isLockedOut = async (key: string) => (await recentAttempts(`login:${key}`, WINDOW)) >= 8;
export const noteFailure = (key: string) => noteAttempt(`login:${key}`);
export const clearFailures = (key: string) => run('DELETE FROM attempts WHERE key = ?', `login:${key}`);

export type NewUser = {
  orgId: string; email: string; name: string; roleId: string | null; password: string;
  teamId?: string | null; managerId?: string | null; title?: string; skills?: string[]; capacity?: number; mustChange?: boolean; platformAdmin?: boolean;
};

export async function createUser(input: NewUser): Promise<Row> {
  const id = crypto.randomUUID();
  await run(
    `INSERT INTO users (id, org_id, email, name, role, role_id, team_id, manager_id, title, skills_json, capacity, must_change_password, platform_admin, password_hash, created_at)
     VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, input.orgId, input.email.toLowerCase().trim(), input.name.trim(), input.roleId, input.teamId ?? null, input.managerId ?? null, input.title ?? '',
    JSON.stringify(input.skills ?? []), input.capacity ?? 1, input.mustChange ? 1 : 0, input.platformAdmin ? 1 : 0, await hashPassword(input.password), now(),
  );
  return (await get('SELECT * FROM users WHERE id = ?', id))!;
}

export const roleByKey = async (orgId: string, key: string) => get('SELECT * FROM roles WHERE org_id = ? AND key = ?', orgId, key);

// ---- Invitations: a manager adds someone, and they choose their own password from a one-time link. ----
const INVITE_DAYS = 7;
/** An invitation lasts 7 days; a password reset (kind 'reset') one hour. */
export async function createInvitation(userId: string, kind: 'invite' | 'reset' = 'invite'): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await run('DELETE FROM invitations WHERE user_id = ?', userId);
  const expires = new Date(Date.now() + (kind === 'reset' ? 3_600_000 : INVITE_DAYS * 864e5)).toISOString();
  await run('INSERT INTO invitations (token_hash, user_id, expires_at, created_at, kind) VALUES (?, ?, ?, ?, ?)', hashToken(token), userId, expires, now(), kind);
  return token;
}
export const invitationFor = (token: string) =>
  get('SELECT u.*, i.expires_at AS invite_expires, i.kind AS invite_kind FROM invitations i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ? AND i.expires_at > ? AND u.active = 1', hashToken(token), now());
export async function acceptInvitation(token: string, password: string): Promise<Row | undefined> {
  const user = await invitationFor(token);
  if (!user) return undefined;
  await run('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', await hashPassword(password), user.id);
  await run('DELETE FROM invitations WHERE user_id = ?', user.id);
  return user;
}
export const temporaryPassword = () => randomBytes(9).toString('base64url');

/** The first manager comes from ADMIN_EMAIL and ADMIN_PASSWORD. Runs once per copy of the app, and creates the account only once. */
let firstManager: Promise<void> | null = null;
export function ensureFirstManager(): Promise<void> {
  firstManager ??= createFirstManager().catch((error) => {
    firstManager = null;
    throw error;
  });
  return firstManager;
}

async function createFirstManager() {
  if ((await all('SELECT id FROM users LIMIT 1')).length) return;
  // Two copies starting together must not both create one.
  const claimed = await run("INSERT INTO settings (key, value) VALUES ('first_manager', ?) ON CONFLICT(key) DO NOTHING", now());
  if (!claimed.changes) return;
  const email = process.env.ADMIN_EMAIL || 'admin@claimsflow.local';
  const generated = randomBytes(12).toString('base64url');
  const password = process.env.ADMIN_PASSWORD || generated;
  try {
    const owner = await roleByKey(DEFAULT_ORG, 'owner');
    await createUser({ orgId: DEFAULT_ORG, email, name: 'Manager', roleId: owner?.id ?? null, password, platformAdmin: true });
  } catch (error) {
    await run("DELETE FROM settings WHERE key = 'first_manager'");
    throw error;
  }
  await withOrg(DEFAULT_ORG, () => audit('System', 'Created first manager', null, email));
  console.log(`First manager: ${email}`);
  if (!process.env.ADMIN_PASSWORD) console.log(`Temporary password: ${generated}`);
}
