import { createHmac } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { later } from './background.ts';
import { all, get, now, orgId, run, withOrg } from './db.ts';

/**
 * Tells other systems what happened, so an organisation's core system (such as ICE) can follow along without anyone
 * typing things twice. Each event becomes one delivery per subscribed webhook. A delivery is posted straight away and
 * retried with growing gaps (1, 5, 30 minutes, 2 and 12 hours) until it succeeds or has been tried six times.
 *
 * Every POST carries `X-ClaimsFlow-Event`, `X-ClaimsFlow-Delivery` and `X-ClaimsFlow-Signature: t=<unix>,v1=<hex>`,
 * where v1 is HMAC-SHA256 of `<t>.<body>` with the webhook's secret. Receivers should check it and reject old `t`.
 */
export const EVENTS = {
  'file.created': 'A file was opened',
  'file.status_changed': 'A file moved on (validating, ready, allocated, handed over…)',
  'file.allocated': 'A file was given to someone, or moved',
  'document.added': 'A document was added to a file',
  'request.sent': 'A request for missing documents was sent',
  'decision.made': 'A decision was recorded or approved',
  'offer.sent': 'An offer, fee proposal or quote was sent to the client',
  'offer.answered': 'The client accepted, declined or countered an offer',
} as const;
export type WebhookEvent = keyof typeof EVENTS;
const GAPS_MINUTES = [1, 5, 30, 120, 720];
const MAX_ATTEMPTS = GAPS_MINUTES.length + 1;

const privateAddress = (ip: string) =>
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip) || ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip) || ip.startsWith('::ffff:127.');

/** Webhooks may only call public HTTPS addresses, so nobody can point ClaimsFlow at machines on its own network. */
export async function checkWebhookUrl(url: string): Promise<string> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return 'Enter a full web address, starting with https://'; }
  const local = process.env.NODE_ENV !== 'production' && process.env.ALLOW_PRIVATE_WEBHOOKS === '1';
  if (parsed.protocol !== 'https:' && !local) return 'The address must start with https://';
  if (parsed.username || parsed.password) return 'Leave the user name and password out of the address.';
  if (local) return '';
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await lookup(host, { all: true }).then((list) => list.map((item) => item.address)).catch(() => []);
  if (!addresses.length) return 'That address could not be found.';
  if (addresses.some(privateAddress)) return 'That address points inside a private network.';
  return '';
}

export async function emit(event: WebhookEvent, data: Record<string, unknown>) {
  const org = orgId();
  const hooks = await all('SELECT * FROM webhooks WHERE org_id = ? AND active = 1', org);
  const wanted = hooks.filter((hook) => {
    const events = JSON.parse(hook.events_json) as string[];
    return !events.length || events.includes(event);
  });
  if (!wanted.length) return;
  const at = now();
  const ids: string[] = [];
  for (const hook of wanted) {
    const id = crypto.randomUUID();
    ids.push(id);
    const payload = JSON.stringify({ id, event, createdAt: at, organisation: org, data });
    await run('INSERT INTO webhook_deliveries (id, org_id, webhook_id, event, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, org, hook.id, event, payload, at, at);
  }
  later(withOrg(org, async () => { for (const id of ids) await deliver(id); }));
}

export const sign = (secret: string, timestamp: number, body: string) => createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

async function deliver(id: string) {
  // Claimed first, so the scheduled retry and the immediate send cannot both post it.
  const claimed = await run("UPDATE webhook_deliveries SET status = 'sending', attempts = attempts + 1 WHERE id = ? AND status = 'pending'", id);
  if (!claimed.changes) return;
  const delivery = (await get('SELECT d.*, w.url, w.secret FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE d.id = ?', id))!;
  const timestamp = Math.floor(Date.now() / 1000);
  let ok = false;
  let response = '';
  try {
    // Checked again at send time, in case the name now points somewhere private.
    const problem = await checkWebhookUrl(delivery.url);
    if (problem) throw new Error(problem);
    const res = await fetch(delivery.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'User-Agent': 'ClaimsFlow-Webhooks/1',
        'X-ClaimsFlow-Event': delivery.event, 'X-ClaimsFlow-Delivery': delivery.id,
        'X-ClaimsFlow-Signature': `t=${timestamp},v1=${sign(delivery.secret, timestamp, delivery.payload)}`,
      },
      body: delivery.payload,
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    ok = res.status >= 200 && res.status < 300;
    response = `${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`.trim();
  } catch (error) {
    response = (error as Error).message.slice(0, 200);
  }
  const attempts = Number(delivery.attempts);
  const status = ok ? 'delivered' : attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
  const next = new Date(Date.now() + (GAPS_MINUTES[attempts - 1] ?? 0) * 60_000).toISOString();
  await run('UPDATE webhook_deliveries SET status = ?, response = ?, next_at = ? WHERE id = ?', status, response, next, id);
  await run('UPDATE webhooks SET last_status = ?, last_at = ? WHERE id = ?', ok ? 'ok' : response || 'failed', now(), delivery.webhook_id);
}

/** Retries that are due, for every organisation. Run by the minute tick. */
export async function deliverDue() {
  await run("UPDATE webhook_deliveries SET status = 'pending' WHERE status = 'sending' AND next_at < ?", new Date(Date.now() - 5 * 60_000).toISOString());
  const due = await all("SELECT id, org_id FROM webhook_deliveries WHERE status = 'pending' AND next_at <= ? ORDER BY next_at LIMIT 50", now());
  for (const row of due) await withOrg(row.org_id, () => deliver(row.id));
  await run("DELETE FROM webhook_deliveries WHERE status IN ('delivered','failed') AND created_at < ?", new Date(Date.now() - 30 * 864e5).toISOString());
}

/** Turns a file row into what the API and webhooks share. Hidden-detail rules do not apply: an API key sees what its organisation sees. */
export const fileEvent = (claim: Record<string, any>) => ({
  id: claim.id, ref: claim.ref, status: claim.status, stage: claim.stage, assignedTo: claim.assigned_to ?? null,
  person: claim.claimant_name, reference: claim.policy_number, subject: claim.vehicle_reg, classId: claim.class_id ?? null, dueAt: claim.due_at ?? null,
});
