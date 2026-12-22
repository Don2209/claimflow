import { allocateWaiting } from './allocation.ts';
import { forgetOldAttempts } from './auth.ts';
import { all, takeLock, withOrg } from './db.ts';
import { invoiceLastMonth } from './platform.ts';
import { checkInboxNow } from './email.ts';
import { restageAll } from './lifecycle.ts';
import { applyRetention, pump, recoverStalledWork } from './pipeline.ts';
import { sendReminders } from './requests.ts';
import { checkDeadlines } from './sla.ts';
import { sweepIncoming } from './uploads.ts';
import { deliverDue } from './webhooks.ts';

/**
 * Everything that happens on a timer, in one place. On Vercel a scheduled request runs it (see /api/cron/tick);
 * the local server runs it every minute. Each step is safe to run twice at once. Work that belongs to an organisation
 * runs once for each active one, inside it.
 */
export async function tick() {
  const problems: string[] = [];
  const step = async (what: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      console.error(`Scheduled work failed while ${what}:`, error);
      problems.push(what);
    }
  };
  await step('bringing stored stages up to date', () => restageAll());
  await step('putting back cut-off work', () => recoverStalledWork());
  const orgs = await all("SELECT id, name FROM organisations WHERE status = 'active' ORDER BY created_at");
  for (const org of orgs) {
    await withOrg(org.id, async () => {
      await step(`checking the email inbox of ${org.name}`, () => checkInboxNow());
      await step(`reminding about missing documents for ${org.name}`, () => sendReminders());
      await step(`allocating waiting files for ${org.name}`, () => allocateWaiting());
      await step(`checking deadlines for ${org.name}`, () => checkDeadlines());
      await step(`applying the retention period for ${org.name}`, () => applyRetention());
    });
  }
  await step('reading waiting documents', () => pump());
  await step('retrying webhooks', () => deliverDue());
  await step('removing abandoned uploads', () => sweepIncoming());
  await step('forgetting old sign-in attempts', () => forgetOldAttempts());
  // Last month's invoices, on the first three days of the month, at most every six hours. Each is made only once.
  if (new Date().getUTCDate() <= 3) await step('issuing invoices', async () => { if (await takeLock('invoices', 6 * 3600_000)) await invoiceLastMonth(); });
  return problems;
}
