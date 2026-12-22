import { createHash, randomBytes } from 'node:crypto';
import { config } from './config.ts';

/**
 * Sign-in with a Google or Microsoft work account (OpenID Connect, authorisation code with PKCE). Switched on by
 * setting a provider's client id and secret. It never creates accounts: the email the provider confirms must already
 * belong to an active person, added by their manager as usual.
 */
type Provider = { id: 'google' | 'microsoft'; label: string; authorize: string; token: string; clientId: string; secret: string; issuer: (iss: string) => boolean };

export function providers(): Provider[] {
  const list: Provider[] = [];
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    list.push({
      id: 'google', label: 'Google', clientId: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET,
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
      issuer: (iss) => iss === 'https://accounts.google.com' || iss === 'accounts.google.com',
    });
  }
  if (process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET) {
    const tenant = process.env.MICROSOFT_TENANT || 'organizations';
    list.push({
      id: 'microsoft', label: 'Microsoft', clientId: process.env.MICROSOFT_CLIENT_ID, secret: process.env.MICROSOFT_CLIENT_SECRET,
      authorize: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`, token: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
      issuer: (iss) => /^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]{36}\/v2\.0$/.test(iss),
    });
  }
  return list;
}

export const provider = (id: string) => providers().find((item) => item.id === id);
const callbackUrl = (id: string) => `${config.publicUrl}/api/sso/${id}/callback`;
const b64url = (buffer: Buffer) => buffer.toString('base64url');

/** Where to send the browser, and what to remember in a short-lived cookie to check the answer. */
export function startUrl(p: Provider) {
  const state = b64url(randomBytes(24));
  const nonce = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const params = new URLSearchParams({
    client_id: p.clientId, response_type: 'code', redirect_uri: callbackUrl(p.id), scope: 'openid email profile',
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  });
  return { url: `${p.authorize}?${params}`, remember: JSON.stringify({ state, nonce, verifier, provider: p.id }) };
}

export class SsoProblem extends Error {}

/** Swaps the code for the provider's signed statement of who signed in, and checks it. Returns their email. */
export async function finish(p: Provider, query: { code?: string; state?: string; error?: string }, remembered: string | undefined): Promise<string> {
  if (query.error) throw new SsoProblem('Sign-in was cancelled.');
  let saved: { state: string; nonce: string; verifier: string; provider: string };
  try {
    saved = JSON.parse(remembered ?? '');
  } catch {
    throw new SsoProblem('That sign-in took too long or was started elsewhere. Try again.');
  }
  if (!query.code || !query.state || saved.state !== query.state || saved.provider !== p.id) throw new SsoProblem('That sign-in could not be checked. Try again.');
  const res = await fetch(p.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: query.code, redirect_uri: callbackUrl(p.id), client_id: p.clientId, client_secret: p.secret, code_verifier: saved.verifier }),
    signal: AbortSignal.timeout(10_000),
  });
  const tokens = await res.json().catch(() => ({})) as { id_token?: string };
  if (!res.ok || !tokens.id_token) throw new SsoProblem(`${p.label} did not confirm the sign-in.`);
  // Received straight from the provider over TLS in exchange for our secret, so its claims can be read without a key check (OIDC Core 3.1.3.7).
  const claims = JSON.parse(Buffer.from(tokens.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(p.clientId) || !p.issuer(String(claims.iss)) || claims.nonce !== saved.nonce || Number(claims.exp) * 1000 < Date.now()) {
    throw new SsoProblem(`${p.label} sent a sign-in that could not be checked.`);
  }
  const email = String(claims.email ?? (p.id === 'microsoft' ? claims.preferred_username : '') ?? '').toLowerCase().trim();
  if (!email.includes('@')) throw new SsoProblem(`${p.label} did not share an email address.`);
  if (p.id === 'google' && claims.email_verified !== true) throw new SsoProblem('That Google address is not verified.');
  return email;
}
