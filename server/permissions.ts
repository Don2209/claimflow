import type { Industry } from './industries.ts';

/**
 * Everything a role can be allowed to do. Managers build their own roles from these, so the list is the contract:
 * every route checks one of them, and the app shows or hides its buttons by them.
 */
export const PERMISSION_GROUPS = [
  {
    id: 'files', label: 'Files', permissions: [
      ['files.view', 'Open files they can see'],
      ['files.create', 'Open new files'],
      ['files.edit', 'Edit file details'],
      ['files.handover', 'Hand over and reopen files'],
      ['files.delete', 'Delete files and their documents'],
      ['files.export', 'Export to CSV and Excel'],
      ['files.receive', 'Can be allocated files'],
    ],
  },
  {
    id: 'documents', label: 'Documents and checks', permissions: [
      ['documents.upload', 'Add documents'],
      ['documents.retype', 'Correct labels and extracted details'],
      ['documents.delete', 'Remove documents'],
      ['flags.resolve', 'Resolve and dismiss flags'],
    ],
  },
  {
    id: 'work', label: 'Notes and decisions', permissions: [
      ['notes.write', 'Write notes and set tasks on files'],
      ['decisions.make', 'Record decisions on files, up to their approval limit'],
      ['decisions.approve', 'Approve decisions above other people\'s limits, up to their own'],
    ],
  },
  {
    id: 'commercial', label: 'Offers and pricing', permissions: [
      ['offers.make', 'Prepare offers, fee proposals and quotes, and record bills'],
      ['offers.approve', 'Approve offers outside the guardrails'],
      ['pricing.manage', 'Set rate cards, guardrails and client volume terms'],
      ['walls.manage', 'Put walls around clients, so only named people see their files'],
      ['conflicts.check', 'Run conflict checks across every file'],
    ],
  },
  {
    id: 'vendors', label: 'Outside vendors', permissions: [
      ['vendors.manage', 'Add and manage outside vendors'],
      ['jobs.assign', 'Send work to vendors, approve their invoices and rate them'],
    ],
  },
  {
    id: 'intake', label: 'Intake', permissions: [
      ['intake.triage', 'Sort incoming email: new file or correspondence'],
      ['intake.merge', 'Merge duplicate files'],
    ],
  },
  {
    id: 'requests', label: 'Document requests', permissions: [
      ['requests.send', 'Write and send requests for missing documents'],
      ['requests.approve', 'Approve requests drafted automatically'],
    ],
  },
  {
    id: 'allocation', label: 'Allocation', permissions: [
      ['allocation.view', 'See the workload board'],
      ['allocation.assign', 'Allocate and reallocate files'],
      ['allocation.rules', 'Change the allocation rules'],
    ],
  },
  {
    id: 'setup', label: 'Set-up', permissions: [
      ['checklists.manage', 'Change checklists'],
      ['inbox.manage', 'Connect the email inbox'],
      ['settings.manage', 'Change organisation settings, deadlines, fields, branding and security'],
      ['integrations.manage', 'Create API keys and webhooks'],
    ],
  },
  {
    id: 'oversight', label: 'Oversight', permissions: [
      ['reports.view', 'See reports and where files are stuck'],
      ['audit.view', 'See the audit trail'],
    ],
  },
  {
    id: 'people', label: 'People', permissions: [
      ['users.manage', 'Add and manage the people below them'],
      ['roles.manage', 'Create and change user types'],
      ['teams.manage', 'Create and change teams'],
    ],
  },
] as const;

export type Permission = (typeof PERMISSION_GROUPS)[number]['permissions'][number][0];
export const PERMISSIONS = PERMISSION_GROUPS.flatMap((group) => group.permissions.map(([id]) => id)) as Permission[];
export const isPermission = (value: string): value is Permission => (PERMISSIONS as string[]).includes(value);

/** Which files a role sees. Ranked, so nobody can give someone a wider view than their own. */
export const SCOPES = ['own', 'team', 'all'] as const;
export type Scope = (typeof SCOPES)[number];
export const scopeRank = (scope: string) => Math.max(0, SCOPES.indexOf(scope as Scope));
export const SCOPE_LABELS: Record<Scope, string> = {
  own: 'Only files allocated to them or opened by them',
  team: 'Files of their team and the teams under it',
  all: 'Every file in the organisation',
};

/**
 * Details a role can be kept from seeing. They are removed on the server, so they never reach the browser.
 * `keys` match extracted document details by name, in every industry.
 */
export const SENSITIVE_FIELDS = [
  { id: 'identity', label: 'ID, passport and licence numbers', keys: /(^|_)(id|identity|national|passport|licen[cs]e|tax|vat|company_reg|registration_number)(_|$)/ },
  { id: 'contact', label: 'Phone numbers and email addresses', keys: /(phone|mobile|email|address)/ },
  { id: 'bank', label: 'Bank account details', keys: /(bank|account|iban|swift|branch_code|card)/ },
  { id: 'money', label: 'Amounts and values', keys: /(amount|total|price|value|salary|income|premium|sum_insured|balance|fee|cost)/ },
] as const;
export type SensitiveField = (typeof SENSITIVE_FIELDS)[number]['id'];
export const isSensitiveField = (value: string): value is SensitiveField => SENSITIVE_FIELDS.some((field) => field.id === value);

export type RoleTemplate = { key: string; name: string; description: string; scope: Scope; permissions: Permission[]; hidden: SensitiveField[]; limit?: number | null };

const except = (...left: Permission[]) => PERMISSIONS.filter((permission) => !left.includes(permission));

/** The roles every new organisation starts with, named in its industry's words. Managers can change all but the Owner. */
export function starterRoles({ words }: Industry): RoleTemplate[] {
  const officer = words.officer.replace(/^./, (letter) => letter.toUpperCase());
  return [
    { key: 'owner', name: 'Owner', description: 'Full control of the organisation, its people and its settings.', scope: 'all', permissions: [...PERMISSIONS], hidden: [] },
    { key: 'manager', name: 'Manager', description: `Runs the ${words.team}: people, rules, checklists and reports.`, scope: 'all', permissions: except('files.receive'), hidden: [] },
    {
      key: 'team_leader', name: 'Team leader', description: `Sorts incoming work, allocates ${words.files} and looks after a team.`, scope: 'team',
      permissions: ['files.view', 'files.create', 'files.edit', 'files.handover', 'files.export', 'documents.upload', 'documents.retype', 'documents.delete', 'flags.resolve',
        'intake.triage', 'intake.merge', 'requests.send', 'requests.approve', 'allocation.view', 'allocation.assign', 'reports.view', 'users.manage',
        'notes.write', 'decisions.make', 'decisions.approve', 'offers.make', 'offers.approve', 'conflicts.check', 'jobs.assign'],
      hidden: [], limit: 100000,
    },
    {
      key: 'officer', name: officer, description: `Works the ${words.files} allocated to them.`, scope: 'own',
      permissions: ['files.view', 'files.edit', 'files.handover', 'files.receive', 'documents.upload', 'documents.retype', 'flags.resolve', 'requests.send', 'notes.write', 'decisions.make', 'offers.make', 'conflicts.check', 'jobs.assign'],
      hidden: [], limit: 10000,
    },
    {
      key: 'intake', name: 'Intake clerk', description: `Sorts incoming email, opens ${words.files} and chases missing documents.`, scope: 'all',
      permissions: ['files.view', 'files.create', 'documents.upload', 'documents.retype', 'intake.triage', 'requests.send', 'notes.write', 'conflicts.check'],
      hidden: ['bank', 'money'],
    },
    { key: 'auditor', name: 'Auditor', description: 'Reads everything, changes nothing.', scope: 'all', permissions: ['files.view', 'files.export', 'reports.view', 'audit.view'], hidden: [] },
  ];
}
