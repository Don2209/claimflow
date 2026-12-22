import { createInvitation, createUser, roleByKey, temporaryPassword } from './auth.ts';
import { audit, batch, get, now, withOrg } from './db.ts';
import { industries } from './industries.ts';
import { organisationSeed } from './migrations.ts';

/**
 * Organisations are walled off from one another: their own people, roles, teams, checklists, files, settings and audit
 * trail. The platform administrator creates them and invites each one's first Owner, who takes it from there.
 */
export class OrgProblem extends Error {}

export const codeFrom = (name: string) => name.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'ORG';

export async function createOrganisation(input: { name: string; code: string; industry: string; ownerName: string; ownerEmail: string; planId?: string }, actor: string) {
  if (!industries[input.industry]) throw new OrgProblem('Choose an industry from the list.');
  const code = input.code.toUpperCase();
  if (await get('SELECT 1 AS x FROM organisations WHERE code = ?', code)) throw new OrgProblem('That code is already used by another organisation.');
  if (await get('SELECT 1 AS x FROM users WHERE email = ?', input.ownerEmail.toLowerCase().trim())) throw new OrgProblem('That email already has an account.');
  const plan = (input.planId && (await get('SELECT * FROM plans WHERE id = ? AND internal = 0', input.planId))) || (await get("SELECT * FROM plans WHERE id = 'plan_team'"));
  if (!plan) throw new OrgProblem('Choose a plan.');
  const id = `org_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
  await batch([
    ['INSERT INTO organisations (id, name, code, industry, plan_id, trial_ends_at, billing_email, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, input.name.trim(), code, input.industry, plan.id, plan.trial_days ? new Date(Date.now() + Number(plan.trial_days) * 864e5).toISOString() : null, input.ownerEmail.toLowerCase().trim(), now()],
    ...organisationSeed(id, input.industry).map((statement) => (typeof statement === 'string' ? [statement] : [statement.sql, ...(statement.args as unknown[])]) as [string, ...unknown[]]),
  ]);
  const owner = await roleByKey(id, 'owner');
  const user = await createUser({ orgId: id, email: input.ownerEmail, name: input.ownerName, roleId: owner?.id ?? null, password: temporaryPassword(), mustChange: true });
  const token = await createInvitation(user.id);
  await withOrg(id, () => audit(actor, 'Created organisation', null, `${input.name} (${code}), Owner ${user.email}`, 'organisation'));
  return { id, code, ownerId: user.id, token };
}
