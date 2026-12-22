import { all, audit, count, get, now, orgId, platformSetting, run, withOrg, type Row } from './db.ts';

/**
 * The platform behind every client: plans and their limits, metered usage, health, invoices and revenue. Only the
 * platform administrator sees across clients; each client's Owner sees their own plan, usage and invoices.
 */

// ---- Metering ----
export type Metric = 'ai_calls' | 'ai_input_tokens' | 'ai_output_tokens' | 'emails' | 'api_calls';
export const month = (date = new Date()) => date.toISOString().slice(0, 7);

/** Adds to a client's count for this month. Never fails the work that caused it. */
export async function meter(metric: Metric, n = 1, org = orgId()) {
  if (!n) return;
  try {
    await run('INSERT INTO usage (org_id, month, metric, n) VALUES (?, ?, ?, ?) ON CONFLICT (org_id, month, metric) DO UPDATE SET n = n + excluded.n', org, month(), metric, n);
  } catch {
    // Metering is never worth breaking real work for.
  }
}

export async function recordError(route: string, message: string, org: string | null) {
  try {
    await run('INSERT INTO platform_errors (org_id, at, route, message) VALUES (?, ?, ?, ?)', org, now(), route.slice(0, 200), message.slice(0, 500));
    await run('DELETE FROM platform_errors WHERE at < ?', new Date(Date.now() - 30 * 864e5).toISOString());
  } catch {
    // As above.
  }
}

// ---- Plans ----
export type Limits = { users?: number; files?: number; documents?: number; storageGb?: number };
export type Overage = { file?: number; document?: number };
export const planView = (row: Row) => ({
  id: row.id as string, name: row.name as string, price: Number(row.price), limits: JSON.parse(row.limits_json) as Limits, overage: JSON.parse(row.overage_json) as Overage,
  trialDays: Number(row.trial_days), active: Boolean(row.active), internal: Boolean(row.internal), sort: Number(row.sort),
});
export type Plan = ReturnType<typeof planView>;
export const plans = async () => (await all('SELECT * FROM plans ORDER BY sort, price')).map(planView);
export const planFor = async (org: Row) => {
  const row = (org.plan_id && (await get('SELECT * FROM plans WHERE id = ?', org.plan_id))) || (await get("SELECT * FROM plans WHERE id = 'plan_team'"));
  return planView(row!);
};
export const currency = () => platformSetting('currency', 'USD');

// ---- Usage ----
export async function usageFor(orgIdValue: string, period = month()) {
  const start = `${period}-01`;
  const [y, m] = period.split('-').map(Number);
  const end = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  const metered = new Map((await all('SELECT metric, n FROM usage WHERE org_id = ? AND month = ?', orgIdValue, period)).map((row) => [row.metric as string, Number(row.n)]));
  const [files, documents, read, failed, storage, users, active, vendors] = await Promise.all([
    count('SELECT COUNT(*) AS n FROM claims WHERE org_id = ? AND created_at >= ? AND created_at < ?', orgIdValue, start, end),
    count('SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND created_at >= ? AND created_at < ?', orgIdValue, start, end),
    count("SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND created_at >= ? AND created_at < ? AND status = 'done'", orgIdValue, start, end),
    count("SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND created_at >= ? AND created_at < ? AND status = 'failed'", orgIdValue, start, end),
    get('SELECT COALESCE(SUM(size), 0) AS n FROM documents WHERE org_id = ?', orgIdValue).then((row) => Number(row?.n ?? 0)),
    count('SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND active = 1', orgIdValue),
    count('SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND active = 1 AND last_login_at > ?', orgIdValue, new Date(Date.now() - 7 * 864e5).toISOString()),
    count("SELECT COUNT(*) AS n FROM vendors WHERE org_id = ? AND status = 'active'", orgIdValue),
  ]);
  const inTokens = metered.get('ai_input_tokens') ?? 0;
  const outTokens = metered.get('ai_output_tokens') ?? 0;
  const inPrice = Number(await platformSetting('ai_input_per_million', '3'));
  const outPrice = Number(await platformSetting('ai_output_per_million', '15'));
  return {
    period, files, documents, read, failed, storageBytes: storage, users, activeUsers: active, vendors,
    aiCalls: metered.get('ai_calls') ?? 0, aiInputTokens: inTokens, aiOutputTokens: outTokens,
    aiCost: Math.round(((inTokens / 1e6) * inPrice + (outTokens / 1e6) * outPrice) * 100) / 100,
    emails: metered.get('emails') ?? 0, apiCalls: metered.get('api_calls') ?? 0,
  };
}
export type Usage = Awaited<ReturnType<typeof usageFor>>;

/** How much of each limit is used, from 0 upwards (1 = all of it). Unlimited limits are left out. */
export function limitUse(plan: Plan, usage: Usage) {
  const out: { key: keyof Limits; label: string; used: number; limit: number; share: number }[] = [];
  const add = (key: keyof Limits, label: string, used: number) => {
    const limit = plan.limits[key];
    if (limit) out.push({ key, label, used, limit, share: used / limit });
  };
  add('users', 'People', usage.users);
  add('files', 'Files this month', usage.files);
  add('documents', 'Documents this month', usage.documents);
  add('storageGb', 'Storage (GB)', Math.round((usage.storageBytes / 1e9) * 100) / 100);
  return out;
}

/** Refuses a new person when the plan's people limit is reached. Files and documents are never refused: they are billed as overage. */
export async function checkUserLimit(orgIdValue: string) {
  const org = await get('SELECT * FROM organisations WHERE id = ?', orgIdValue);
  if (!org) return null;
  const plan = await planFor(org);
  if (!plan.limits.users) return null;
  const users = await count('SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND active = 1', orgIdValue);
  return users >= plan.limits.users ? `Your ${plan.name} plan allows ${plan.limits.users} people. Ask about a larger plan to add more.` : null;
}

// ---- Health ----
export type Health = { level: 'ok' | 'attention' | 'critical' | 'suspended'; reasons: { level: 'attention' | 'critical'; text: string }[] };
export async function healthFor(org: Row, usage: Usage, plan: Plan): Promise<Health> {
  if (org.status === 'suspended') return { level: 'suspended', reasons: [] };
  const reasons: Health['reasons'] = [];
  const week = new Date(Date.now() - 7 * 864e5).toISOString();
  const [stuck, failedWeek, hooksFailed, errors, overdue, lastLogin] = await Promise.all([
    count("SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND status IN ('queued','reading') AND created_at < ?", org.id, new Date(Date.now() - 30 * 60_000).toISOString()),
    count("SELECT COUNT(*) AS n FROM documents WHERE org_id = ? AND status = 'failed' AND created_at > ?", org.id, week),
    count("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE org_id = ? AND status = 'failed' AND created_at > ?", org.id, week),
    count('SELECT COUNT(*) AS n FROM platform_errors WHERE org_id = ? AND at > ?', org.id, new Date(Date.now() - 864e5).toISOString()),
    get("SELECT number, due_at FROM invoices WHERE org_id = ? AND status = 'sent' AND due_at < ? ORDER BY due_at LIMIT 1", org.id, now()),
    get('SELECT MAX(last_login_at) AS at FROM users WHERE org_id = ?', org.id),
  ]);
  if (stuck) reasons.push({ level: 'critical', text: `${stuck} document${stuck === 1 ? '' : 's'} waiting more than 30 minutes to be read` });
  if (overdue) reasons.push({ level: 'critical', text: `Invoice ${overdue.number} is overdue since ${String(overdue.due_at).slice(0, 10)}` });
  if (org.trial_ends_at) {
    const days = Math.ceil((new Date(org.trial_ends_at).getTime() - Date.now()) / 864e5);
    if (days < 0) reasons.push({ level: 'critical', text: `Trial ended ${-days} day${days === -1 ? '' : 's'} ago` });
    else if (days <= 7) reasons.push({ level: 'attention', text: `Trial ends in ${days} day${days === 1 ? '' : 's'}` });
  }
  if (failedWeek) reasons.push({ level: 'attention', text: `${failedWeek} document${failedWeek === 1 ? '' : 's'} could not be read this week` });
  if (hooksFailed) reasons.push({ level: 'attention', text: `${hooksFailed} webhook deliver${hooksFailed === 1 ? 'y' : 'ies'} failed this week` });
  if (errors) reasons.push({ level: 'attention', text: `${errors} server error${errors === 1 ? '' : 's'} in the last day` });
  for (const use of limitUse(plan, usage)) {
    if (use.share >= 1) reasons.push({ level: 'attention', text: `${use.label}: ${use.used.toLocaleString('en')} of ${use.limit.toLocaleString('en')}, over the plan` });
    else if (use.share >= 0.85) reasons.push({ level: 'attention', text: `${use.label}: ${Math.round(use.share * 100)}% of the plan used` });
  }
  const idle = lastLogin?.at ? Math.floor((Date.now() - new Date(lastLogin.at).getTime()) / 864e5) : null;
  if (idle === null ? Date.now() - new Date(org.created_at).getTime() > 7 * 864e5 : idle >= 14) {
    reasons.push({ level: 'attention', text: idle === null ? 'Nobody has signed in yet' : `Nobody has signed in for ${idle} days` });
  }
  const level = reasons.some((r) => r.level === 'critical') ? 'critical' : reasons.length ? 'attention' : 'ok';
  return { level, reasons };
}

// ---- Invoices ----
export type InvoiceLine = { label: string; quantity: number; unit: number; amount: number };
const round2 = (n: number) => Math.round(n * 100) / 100;
export const invoiceView = (row: Row) => ({
  id: row.id as string, orgId: row.org_id as string, number: row.number as string, period: row.period as string, lines: JSON.parse(row.lines_json) as InvoiceLine[],
  total: Number(row.total), currency: row.currency as string,
  status: (row.status === 'sent' && row.due_at < now() ? 'overdue' : row.status) as 'draft' | 'sent' | 'overdue' | 'paid' | 'void',
  issuedAt: row.issued_at as string, dueAt: row.due_at as string, paidAt: row.paid_at as string | null, note: row.note as string,
  orgName: (row.org_name as string | undefined) ?? undefined,
});

/** The invoice for one client and one month: the plan, plus files and documents beyond its limits. Made once. */
export async function makeInvoice(org: Row, period: string, actor: string) {
  const existing = await get('SELECT * FROM invoices WHERE org_id = ? AND period = ?', org.id, period);
  if (existing) return { invoice: invoiceView(existing), created: false };
  const plan = await planFor(org);
  if (plan.internal) return { invoice: null, created: false };
  // A month spent wholly in the trial is free.
  const periodEnd = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1));
  if (org.trial_ends_at && new Date(org.trial_ends_at) >= periodEnd) return { invoice: null, created: false };
  const usage = await usageFor(org.id, period);
  const lines: InvoiceLine[] = [{ label: `${plan.name} plan, ${period}`, quantity: 1, unit: plan.price, amount: plan.price }];
  const extraFiles = plan.limits.files ? Math.max(0, usage.files - plan.limits.files) : 0;
  const extraDocs = plan.limits.documents ? Math.max(0, usage.documents - plan.limits.documents) : 0;
  if (extraFiles && plan.overage.file) lines.push({ label: `Files beyond ${plan.limits.files}`, quantity: extraFiles, unit: plan.overage.file, amount: round2(extraFiles * plan.overage.file) });
  if (extraDocs && plan.overage.document) lines.push({ label: `Documents beyond ${plan.limits.documents}`, quantity: extraDocs, unit: plan.overage.document, amount: round2(extraDocs * plan.overage.document) });
  const total = round2(lines.reduce((sum, line) => sum + line.amount, 0));
  const seq = (await count('SELECT COUNT(*) AS n FROM invoices')) + 1;
  const number = `CF-${period.replace('-', '')}-${String(seq).padStart(4, '0')}`;
  const id = crypto.randomUUID();
  const issued = now();
  const due = new Date(Date.now() + 14 * 864e5).toISOString();
  await run('INSERT INTO invoices (id, org_id, number, period, lines_json, total, currency, status, issued_at, due_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, org.id, number, period, JSON.stringify(lines), total, await currency(), 'sent', issued, due);
  await withOrg(org.id, () => audit(actor, 'Issued an invoice', null, `${number}: ${total.toLocaleString('en')}`, 'billing'));
  const invoice = invoiceView((await get('SELECT * FROM invoices WHERE id = ?', id))!);
  const to = (org.billing_email as string) || ((await get("SELECT u.email FROM users u JOIN roles r ON r.id = u.role_id WHERE u.org_id = ? AND r.key = 'owner' AND u.active = 1 LIMIT 1", org.id))?.email as string | undefined);
  if (to && total > 0) {
    const { sendSystemEmail, appUrl } = await import('./notify.ts');
    void sendSystemEmail(to, `ClaimsFlow invoice ${number}`, `Your invoice for ${period}:\n\n${lines.map((l) => `${l.label}: ${invoice.currency} ${l.amount.toLocaleString('en')}`).join('\n')}\n\nTotal: ${invoice.currency} ${total.toLocaleString('en')}, due ${due.slice(0, 10)}.\n\nSee it under Settings, Plan and billing: ${appUrl()}/settings`).catch(() => undefined);
  }
  return { invoice, created: true };
}

/** On the first days of a month, last month's invoices go out for every client that owes one. */
export async function invoiceLastMonth() {
  const last = new Date();
  last.setUTCDate(1);
  last.setUTCMonth(last.getUTCMonth() - 1);
  const period = month(last);
  const orgs = await all("SELECT * FROM organisations WHERE status = 'active' AND created_at < ?", `${month()}-01`);
  for (const org of orgs) await makeInvoice(org, period, 'ClaimsFlow billing');
}

/** Monthly recurring revenue: every active, paying client's plan price. */
export async function revenue() {
  const rows = await all(
    "SELECT o.id, o.trial_ends_at, p.price, p.internal FROM organisations o LEFT JOIN plans p ON p.id = o.plan_id WHERE o.status = 'active'",
  );
  const paying = rows.filter((row) => !row.internal && Number(row.price) > 0 && !(row.trial_ends_at && row.trial_ends_at > now()));
  const trials = rows.filter((row) => !row.internal && row.trial_ends_at && row.trial_ends_at > now());
  const months = await all(
    "SELECT period, SUM(total) AS billed, SUM(CASE WHEN status = 'paid' THEN total ELSE 0 END) AS paid FROM invoices WHERE status <> 'void' GROUP BY period ORDER BY period DESC LIMIT 12",
  );
  const outstanding = await get("SELECT COALESCE(SUM(total), 0) AS n, COUNT(*) AS c FROM invoices WHERE status = 'sent'");
  const overdue = await get("SELECT COALESCE(SUM(total), 0) AS n, COUNT(*) AS c FROM invoices WHERE status = 'sent' AND due_at < ?", now());
  return {
    currency: await currency(),
    mrr: paying.reduce((sum, row) => sum + Number(row.price), 0), paying: paying.length, trials: trials.length,
    trialValue: trials.reduce((sum, row) => sum + Number(row.price ?? 0), 0),
    outstanding: Number(outstanding?.n ?? 0), outstandingCount: Number(outstanding?.c ?? 0),
    overdue: Number(overdue?.n ?? 0), overdueCount: Number(overdue?.c ?? 0),
    months: months.reverse().map((row) => ({ period: row.period as string, billed: Number(row.billed), paid: Number(row.paid) })),
  };
}
