import { later } from './background.ts';
import { config } from './config.ts';
import { all, get, now, orgId, run, withOrg } from './db.ts';

/**
 * Tells people about things that need them: a file given to them, a document that arrived, a mention, a task, a
 * deadline, a decision waiting for approval. Each notice goes to the bell in the app, and by email to people who keep
 * email notices on, when the organisation can send email. Sending never holds up the work that caused it.
 */
export type NoticeKind = 'assigned' | 'document' | 'mention' | 'task' | 'overdue' | 'due_soon' | 'escalated' | 'approval' | 'decided' | 'request' | 'offer';

export async function notify(userIds: (string | null | undefined)[], notice: { kind: NoticeKind; title: string; body?: string; claimId?: string | null }, exceptUserId?: string | null) {
  const org = orgId();
  const targets = [...new Set(userIds.filter((id): id is string => Boolean(id) && id !== exceptUserId))];
  if (!targets.length) return;
  const people = await all(`SELECT id, email, name, notify_email FROM users WHERE org_id = ? AND active = 1 AND id IN (${targets.map(() => '?').join(',')})`, org, ...targets);
  const link = notice.claimId ? `/claims/${notice.claimId}` : '';
  for (const person of people) {
    await run(
      'INSERT INTO notifications (id, org_id, user_id, kind, title, body, claim_id, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      crypto.randomUUID(), org, person.id, notice.kind, notice.title.slice(0, 300), (notice.body ?? '').slice(0, 2000), notice.claimId ?? null, link, now(),
    );
  }
  const emailed = people.filter((person) => person.notify_email);
  if (emailed.length) later(withOrg(org, () => emailNotices(emailed.map((person) => ({ email: person.email, name: person.name })), notice, link)));
}

async function emailNotices(people: { email: string; name: string }[], notice: { title: string; body?: string }, link: string) {
  const { canSend } = await import('./email.ts');
  if (!(await canSend())) return;
  for (const person of people) {
    const text = [`Hello ${person.name.split(' ')[0]},`, '', notice.title, ...(notice.body ? ['', notice.body] : []), ...(link ? ['', `${appUrl()}${link}`] : []),
      '', 'You can turn these emails off in ClaimsFlow under Settings.'].join('\n');
    await sendSystemEmail(person.email, `ClaimsFlow: ${notice.title}`, text).catch((error) => console.error('Notice not emailed:', error));
  }
}

/** Where people open the app. The API and the screens share one address in production. */
export const appUrl = () => (process.env.APP_URL || config.publicUrl).replace(/\/$/, '');

/** An email from ClaimsFlow itself: through SMTP when it is set up, otherwise through the organisation's own mailbox. */
export async function sendSystemEmail(to: string, subject: string, text: string) {
  const { sendEmail, sendFromClaims } = await import('./email.ts');
  const { meter } = await import('./platform.ts');
  await meter('emails');
  if (config.smtp) return sendEmail(to, subject, text);
  await sendFromClaims({ to, subject, text });
}

/** People in the organisation who hold a permission (Owners hold them all). */
export async function peopleWith(permission: string, extra = ''): Promise<string[]> {
  const rows = await all(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.org_id = ? AND u.active = 1
     AND (r.key = 'owner' OR EXISTS (SELECT 1 FROM json_each(r.permissions_json) WHERE value = ?)) ${extra}`,
    orgId(), permission,
  );
  return rows.map((row) => row.id as string);
}

/** Whoever leads the team of this file's person, or of the file itself. */
export async function teamLeadFor(claim: { team_id?: string | null; assigned_to?: string | null }): Promise<string | null> {
  const person = claim.assigned_to ? await get('SELECT team_id, manager_id FROM users WHERE id = ?', claim.assigned_to) : undefined;
  if (person?.manager_id) return person.manager_id as string;
  const teamId = person?.team_id ?? claim.team_id;
  if (!teamId) return null;
  return ((await get('SELECT lead_user_id FROM teams WHERE id = ?', teamId))?.lead_user_id as string | undefined) ?? null;
}

export const unreadCount = async (userId: string) =>
  Number((await get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId))?.n ?? 0);
