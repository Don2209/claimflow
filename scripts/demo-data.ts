/**
 * Fills a LOCAL database with realistic demo data, so every chart, queue and report has something to show.
 *
 *   node --disable-warning=ExperimentalWarning scripts/demo-data.ts           adds it
 *   node --disable-warning=ExperimentalWarning scripts/demo-data.ts --remove  takes all of it out again
 *
 * It adds six client organisations (one per industry) and fills your own organisation too. It adds people,
 * teams, six months of files with documents, flags, requests, intake items, notes, tasks, decisions, offers,
 * bills, walls, vendors and their jobs, usage, invoices and a few server errors.
 *
 * Nothing goes to the AI: every document is stored as already read. Every demo person and vendor signs in with
 * the password printed at the end. It refuses to run against Turso, so it can never touch the live database.
 */
import { createHash } from 'node:crypto';
import { hashPassword } from '../server/auth.ts';
import { checklistFrom, factsFor, stageFrom } from '../server/claims.ts';
import { commercialSettings, DEFAULT_COMMERCIAL, packFor, saveCommercialSettings, work, type Calc, type Line, type OfferBody, type Phase } from '../server/commercial.ts';
import { config } from '../server/config.ts';
import { all, batch as rawBatch, get, platformSetting, run as rawRun, setPlatformSetting as rawSetPlatformSetting, withOrg } from '../server/db.ts';
import { documentTypes } from '../server/doctypes.ts';
import { deleteFile, saveFile } from '../server/files.ts';
import { industries } from '../server/industries.ts';
import { createOrganisation } from '../server/orgs.ts';
import { deadlineSettings, DEFAULT_DEADLINES, dueFor, refreshDue, saveDeadlineSettings } from '../server/sla.ts';
import { vendorPack } from '../server/vendors.ts';

if (config.databaseUrl) {
  console.error('TURSO_DATABASE_URL is set. Demo data is for a local database only.');
  process.exit(1);
}
// The app may be running against the same file. SQLite can answer "busy" at once rather than wait, so try again.
async function retry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY' || attempt > 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200 + attempt * 50));
    }
  }
}
const run = (sql: string, ...args: unknown[]) => retry(() => rawRun(sql, ...args));
const batch = (statements: [string, ...unknown[]][]) => retry(() => rawBatch(statements));
const setPlatformSetting = (key: string, value: string) => retry(() => rawSetPlatformSetting(key, value));
await run('PRAGMA busy_timeout = 15000');
const PASSWORD = 'demo-password-2027';
const SEED_KEY = 'demo_seed';
type Seed = { auditFrom: number; orgs: string[]; claims: string[]; users: string[]; teams: string[]; vendors: string[]; accounts: string[]; inbound: string[]; documents: string[] };

// ---------------------------------------------------------------- removing
if (process.argv.includes('--remove')) {
  const raw = await platformSetting(SEED_KEY);
  if (!raw) {
    console.log('There is no demo data to remove.');
    process.exit(0);
  }
  const seed = JSON.parse(raw) as Seed;
  const tables = (await all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'claims_fts%'")).map((t) => t.name as string);
  const columns = new Map<string, string[]>();
  for (const t of tables) columns.set(t, (await all(`PRAGMA table_info(${t})`)).map((c) => c.name as string));
  const inList = async (table: string, column: string, ids: string[]) => {
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      await run(`DELETE FROM ${table} WHERE ${column} IN (${part.map(() => '?').join(',')})`, ...part);
    }
  };
  for (const id of seed.documents) await deleteFile(id).catch(() => undefined);
  // Everything that points at demo rows goes too, so the order of deleting does not matter.
  await run('PRAGMA foreign_keys = OFF');
  // Your own organisation: only what the demo added.
  for (const t of tables) if (columns.get(t)!.includes('claim_id') && t !== 'claims') await inList(t, 'claim_id', seed.claims);
  const refs = seed.claims.length ? (await all(`SELECT ref FROM claims WHERE id IN (${seed.claims.map(() => '?').join(',')})`, ...seed.claims)).map((r) => r.ref as string) : [];
  // Only trail entries the demo added: earlier entries can carry the same references.
  for (const [column, ids] of [['claim_ref', refs], ['actor_id', seed.users]] as const) {
    for (let i = 0; i < ids.length; i += 400) {
      const part = ids.slice(i, i + 400);
      await run(`DELETE FROM audit WHERE id > ? AND ${column} IN (${part.map(() => '?').join(',')})`, seed.auditFrom, ...part);
    }
  }
  await inList('claims', 'id', seed.claims);
  await inList('inbound', 'id', seed.inbound);
  await inList('vendors', 'id', seed.vendors);
  await inList('teams', 'id', seed.teams);
  // The demo organisations: everything in them, including rows that point at their files and file types.
  for (const org of seed.orgs) {
    const claims = (await all('SELECT id FROM claims WHERE org_id = ?', org)).map((r) => r.id as string);
    for (const t of tables) if (columns.get(t)!.includes('claim_id') && !columns.get(t)!.includes('org_id')) await inList(t, 'claim_id', claims);
    await run('DELETE FROM checklist_items WHERE class_id IN (SELECT id FROM classes WHERE org_id = ?)', org);
  }
  for (const t of tables) if (columns.get(t)!.includes('org_id') && t !== 'organisations') await inList(t, 'org_id', seed.orgs);
  for (const org of seed.orgs) await run('DELETE FROM settings WHERE key LIKE ?', `o:${org}:%`);
  // The demo set your own organisation's pricing to Namibian dollars and turned on turnaround targets; both go too.
  await run("DELETE FROM settings WHERE key IN ('o:org_default:commercial', 'o:org_default:deadlines')");
  await inList('sessions', 'user_id', seed.users);
  await inList('invitations', 'user_id', seed.users);
  await inList('users', 'id', seed.users);
  await inList('vendor_sessions', 'account_id', seed.accounts);
  await inList('vendor_accounts', 'id', seed.accounts);
  await inList('organisations', 'id', seed.orgs);
  await run('DELETE FROM settings WHERE key = ?', SEED_KEY);
  await run('PRAGMA foreign_keys = ON');
  console.log(`Removed the demo data: ${seed.orgs.length} organisations, ${seed.claims.length} files in your own, ${seed.users.length} people, ${seed.documents.length} stored documents.`);
  process.exit(0);
}

if (await platformSetting(SEED_KEY)) {
  console.error('Demo data is already in. Remove it first with --remove.');
  process.exit(1);
}
const seed: Seed = { auditFrom: Number((await get('SELECT COALESCE(MAX(id), 0) AS n FROM audit'))!.n), orgs: [], claims: [], users: [], teams: [], vendors: [], accounts: [], inbound: [], documents: [] };

// ---------------------------------------------------------------- helpers
let state = 20271221;
const rand = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
const chance = (p: number) => rand() < p;
const between = (a: number, b: number) => a + rand() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const weighted = <T>(items: [T, number][]): T => {
  let r = rand() * items.reduce((s, [, w]) => s + w, 0);
  for (const [item, w] of items) if ((r -= w) <= 0) return item;
  return items[items.length - 1][0];
};
const uuid = () => crypto.randomUUID();
const NOW = Date.now();
const DAY = 864e5;
/** A moment `days` ago, inside working hours. */
const ago = (days: number) => {
  const d = new Date(NOW - days * DAY);
  d.setUTCHours(int(6, 15), int(0, 59), int(0, 59));
  return Math.min(d.getTime(), NOW - 60_000);
};
const iso = (ms: number) => new Date(Math.min(ms, NOW - 30_000)).toISOString();
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const moneyText = (n: number) => `N$ ${n.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const roundTo = (n: number, step: number) => Math.round(n / step) * step;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');

const FIRST = ['Ndapewa', 'Tangeni', 'Johannes', 'Maria', 'Petrus', 'Selma', 'Hilma', 'Erastus', 'Frieda', 'Gideon', 'Anna', 'Simon', 'Rauna', 'Victor', 'Loide', 'Elias', 'Martha', 'Tobias', 'Saara', 'Fillemon', 'Helena', 'David', 'Ruth', 'Lukas', 'Ester', 'Abner', 'Ingrid', 'Werner', 'Chantal', 'Pieter', 'Monique', 'Hendrik', 'Kauna', 'Uazuva', 'Vetaruhe', 'Kandjii', 'Nangula', 'Shikongo', 'Aina', 'Ndeshi', 'Rosalia', 'Jason', 'Michelle', 'Brian', 'Lisa', 'Kevin', 'Precious', 'Tatenda', 'Rumbi', 'Farai'];
const LAST = ['Amutenya', 'Shikongo', 'Nangolo', 'Haufiku', 'Iipumbu', 'Nghipondoka', 'Shilongo', 'Kapofi', 'Mbumba', 'Hamutenya', 'Kambonde', 'Nakale', 'Shivute', 'Tjiriange', 'Kavari', 'Hoveka', 'Katjiuongua', 'van Wyk', 'Botha', 'Swartbooi', 'Gaseb', 'Goagoseb', '!Naruseb', 'Isaacks', 'Beukes', 'Fredericks', 'Muller', 'Schmidt', 'Nel', 'Mouton', 'Ndjoze', 'Kasuto', 'Sheya', 'Mutorwa', 'Sibanda', 'Moyo', 'Chikwanha', 'Ndlovu'];
const COMPANIES = ['Namib Mills', 'Kunene Logistics', 'Etosha Retail', 'Okahandja Timber', 'Rundu Agri Supplies', 'Swakop Uranium Services', 'Oshana Builders', 'Khomas Medical Group', 'Ondangwa Fuel', 'Lüderitz Seafoods', 'Caprivi Cattle Ranch', 'Erongo Steel', 'Gobabis Meat Traders', 'Keetmanshoop Hardware', 'Tsumeb Copper Works', 'Otjiwarongo Motors', 'Walvis Cold Storage', 'Henties Holiday Homes', 'Brandberg Mining', 'Mariental Dairy'];
const TOWNS = ['Windhoek', 'Swakopmund', 'Walvis Bay', 'Oshakati', 'Ondangwa', 'Rundu', 'Katima Mulilo', 'Otjiwarongo', 'Keetmanshoop', 'Rehoboth', 'Okahandja', 'Gobabis', 'Tsumeb', 'Lüderitz'];
const person = () => `${pick(FIRST)} ${pick(LAST)}`;
/** Who sends files in: brokers, agents and partners, by industry. */
const SENDERS: Record<string, string[]> = {
  insurance: ['namibrokers.example', 'erongo-brokers.example', 'kalahari-insurance-brokers.example', 'nghipondoka-brokers.example', 'fnb-bancassurance.example'],
  lending: ['retail-branch-windhoek.example', 'oshakati-branch.example', 'dealer-otjiwarongo-motors.example', 'estate-agents-namibia.example'],
  legal: ['corporate-referrals.example', 'bank-panel.example', 'insurer-panel.example'],
  customs: ['msc-agency.example', 'maersk-walvis.example', 'trans-kalahari-freight.example'],
  property: ['property24.example', 'walk-in-office.example', 'pam-golding.example'],
  hiring: ['linkedin-referral.example', 'recruit-namibia.example'],
};

const subjectFor: Record<string, () => string> = {
  insurance: () => `N ${int(1000, 99999)} ${pick(['W', 'SH', 'OS', 'WB', 'RU', 'KM', 'OK'])}`,
  lending: () => pick([`Erf ${int(100, 9999)}, ${pick(TOWNS)}`, `${pick(['Toyota Hilux', 'VW Polo', 'Ford Ranger', 'Nissan NP200', 'Isuzu D-Max'])} ${int(2016, 2026)}`, 'Salary deduction', 'Fixed deposit']),
  legal: () => (chance(0.5) ? pick(COMPANIES) : person()),
  customs: () => (chance(0.7) ? `${pick(['MSCU', 'MAEU', 'CMAU', 'HLXU', 'TGHU'])}${int(1000000, 9999999)}` : `Truck N ${int(10000, 99999)} W`),
  property: () => `${pick(['Unit', 'Flat', 'Shop', 'Office', 'House'])} ${int(1, 48)}, ${pick(['Klein Windhoek', 'Ludwigsdorf', 'Olympia', 'Eros', 'Kleine Kuppe', 'Vineta', 'Meersig', 'Kramersdorf', 'Pionierspark'])}`,
  hiring: () => pick(['Accountant', 'Driver (Code 14)', 'Registered nurse', 'Sales representative', 'Mechanic', 'Software developer', 'Receptionist', 'Electrician', 'Pharmacist', 'Warehouse supervisor']),
};
const referenceFor: Record<string, () => string> = {
  insurance: () => `POL-${int(100000, 999999)}`,
  lending: () => `APP-${int(10000, 99999)}`,
  legal: () => (chance(0.6) ? `HC-MD-CIV-ACT-${pick(['CON', 'DEL', 'OTH'])}-2026/${int(100, 4999)}` : `OKL/${int(1000, 9999)}`),
  customs: () => `${pick(['MEDU', 'MAEU', 'WVB'])}${int(10000000, 99999999)}`,
  property: () => (chance(0.5) ? `LEASE-${int(1000, 9999)}` : `T${int(1000, 9999)}/${int(1990, 2026)}`),
  hiring: () => `EMP-${int(1000, 9999)}`,
};
const personFor = (industry: string) => (['legal', 'customs'].includes(industry) && chance(0.55) ? pick(COMPANIES) : person());
/** The headline amount for a file, by industry and type. */
const valueFor = (industry: string, cls: string) => {
  switch (industry) {
    case 'insurance': return roundTo(cls.startsWith('Motor') ? between(8_000, 260_000) : cls === 'Funeral and life' ? between(10_000, 150_000) : between(3_000, 480_000), 50);
    case 'lending': return roundTo(cls === 'Home loan' ? between(600_000, 2_800_000) : cls === 'Business loan' ? between(80_000, 1_500_000) : cls === 'Vehicle finance' ? between(120_000, 650_000) : between(5_000, 90_000), 500);
    case 'legal': return roundTo(between(40_000, 3_500_000), 1000);
    case 'customs': return roundTo(between(25_000, 1_800_000), 100);
    case 'property': return roundTo(cls === 'Property sale' ? between(650_000, 4_500_000) : between(4_500, 38_000), 50);
    default: return roundTo(between(96_000, 780_000), 1000);
  }
};
const FLAGS: Record<string, string[][]> = {
  insurance: [['Registration differs between documents', 'The claim form and the police report give different registrations.'], ['Loss date outside the policy', 'The date of loss is after the policy end date.'], ['Quote higher than the assessor', 'The repair quote is well above the assessed amount.'], ['Driver licence expired', 'The licence expired before the date of loss.'], ['Signature missing', 'The claim form is not signed.']],
  lending: [['ID number differs', 'The application form and the ID copy give different numbers.'], ['Payslip older than 3 months', 'The latest payslip is from more than three months ago.'], ['Income does not match the bank statement', 'The stated salary is not seen on the statement.'], ['Unsigned application', 'The application form is not signed.']],
  legal: [['Possible conflict', 'The other party appears on another matter.'], ['Deadline within 7 days', 'A filing deadline is close.'], ['Case number differs', 'The summons and the instruction give different case numbers.'], ['Mandate not signed', 'The power of attorney is not signed.']],
  customs: [['Weight differs', 'The bill of lading and the packing list give different gross weights.'], ['Invoice total differs', 'The commercial invoice and the declaration differ.'], ['Permit missing for food import', 'A food import needs a health permit.'], ['Package count differs', 'The packing list and the waybill give a different number of packages.']],
  property: [['Income below the rent rule', 'Rent is more than a third of the stated income.'], ['ID copy expired', 'The ID copy is past its expiry date.'], ['Lease number differs', 'Two documents give different lease numbers.']],
  hiring: [['Qualification not verified', 'The certificate has no verification stamp.'], ['Work permit expires soon', 'The work permit expires within 60 days.'], ['Tax number differs', 'The tax certificate and the form give different numbers.']],
};
const NOTES = ['Spoke to the client, they will send the rest this week.', 'Called twice, no answer. Will try again tomorrow.', 'Waiting on the assessor before we decide.', 'Client asked for an update by Friday.', 'Checked against last year, nothing unusual.', 'Please look at the second quote, it seems high.', 'Approved by the team leader on the phone.', 'Documents look complete now.', 'Client prefers WhatsApp for updates.', 'Escalated to the manager because of the amount.'];
const TASKS = ['Call the client back', 'Ask for a clearer copy of the ID', 'Check the second quote', 'Confirm the bank details', 'Send the outcome letter', 'Book the site visit', 'Get sign-off from the manager', 'Chase the outstanding document', 'Update the client on progress', 'Check the amount against the policy limit'];

// A small but real PDF, so any demo document opens.
function pdf(title: string, lines: string[]) {
  const esc = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, (m) => `\\${m}`);
  let y = 790;
  const parts = [`BT /F1 16 Tf 56 ${y} Td (${esc(title)}) Tj ET`, `BT /F1 9 Tf 56 ${(y -= 18)} Td (Demo document made by scripts/demo-data.ts) Tj ET`];
  y -= 14;
  for (const line of lines) parts.push(`BT /F1 11 Tf 56 ${(y -= 20)} Td (${esc(line)}) Tj ET`);
  const stream = parts.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}

// ---------------------------------------------------------------- the organisations
type OrgPlan = {
  id?: string; name: string; code: string; industry: string; plan: string; files: number; ageDays: number; trialDays?: number; idle?: boolean;
  people: { leaders: number; officers: number; intake: number; auditor: boolean; manager: boolean }; teams: string[];
};
const ORGS: OrgPlan[] = [
  { id: 'org_default', name: '', code: 'CF', industry: 'insurance', plan: 'plan_internal', files: 640, ageDays: 190, people: { leaders: 3, officers: 10, intake: 2, auditor: true, manager: true }, teams: ['Motor', 'Life and medical', 'Property and agriculture'] },
  { name: 'Zambezi Assurance', code: 'ZAM', industry: 'insurance', plan: 'plan_enterprise', files: 520, ageDays: 260, people: { leaders: 3, officers: 12, intake: 2, auditor: true, manager: true }, teams: ['Motor claims', 'Non-motor', 'Large losses'] },
  { name: 'Kalahari Lending', code: 'KAL', industry: 'lending', plan: 'plan_business', files: 430, ageDays: 220, people: { leaders: 2, officers: 8, intake: 2, auditor: true, manager: true }, teams: ['Retail credit', 'Business and home loans'] },
  { name: 'Okavango Legal', code: 'OKL', industry: 'legal', plan: 'plan_team', files: 260, ageDays: 200, people: { leaders: 2, officers: 7, intake: 1, auditor: false, manager: true }, teams: ['Litigation', 'Property and estates'] },
  { name: 'Etosha Properties', code: 'ETP', industry: 'property', plan: 'plan_team', files: 190, ageDays: 150, people: { leaders: 1, officers: 5, intake: 1, auditor: false, manager: true }, teams: ['Rentals', 'Sales'] },
  { name: 'Walvis Bay Clearing', code: 'WBC', industry: 'customs', plan: 'plan_starter', files: 120, ageDays: 9, trialDays: 5, people: { leaders: 1, officers: 2, intake: 0, auditor: false, manager: false }, teams: ['Port desk'] },
  { name: 'Namib Talent', code: 'NTL', industry: 'hiring', plan: 'plan_starter', files: 55, ageDays: 120, idle: true, people: { leaders: 1, officers: 2, intake: 0, auditor: false, manager: false }, teams: ['Onboarding'] },
];

const hash = await hashPassword(PASSWORD);
const roleId = async (org: string, key: string) => (await get('SELECT id FROM roles WHERE org_id = ? AND key = ?', org, key))?.id as string | undefined;
const audits: [string, ...unknown[]][] = [];
const auditRow = (org: string, at: string, actor: string, actorId: string | null, action: string, ref: string | null, detail = '', entity = 'file') =>
  audits.push(['INSERT INTO audit (at, actor, action, claim_ref, detail, org_id, actor_id, entity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', at, actor, action, ref, detail, org, actorId, entity]);
const flush = async (list: [string, ...unknown[]][]) => {
  for (let i = 0; i < list.length; i += 400) await batch(list.slice(i, i + 400));
  list.length = 0;
};

type Person = { id: string; name: string; teamId: string | null; key: string };
const accounts = new Map<string, string>(); // vendor email -> account id, shared across clients
const summary: string[] = [];

for (const plan of ORGS) {
  const industry = industries[plan.industry];
  const domain = plan.id === 'org_default' ? 'claimsflow.demo.example' : `${slug(plan.name).replace(/\./g, '')}.example`;
  // 1. The organisation and its Owner.
  let org = plan.id ?? '';
  let owner: Person;
  const orgCreated = ago(plan.ageDays + 3);
  if (org) {
    const me = (await get("SELECT u.id, u.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.org_id = ? AND r.key = 'owner' ORDER BY u.created_at LIMIT 1", org))!;
    owner = { id: me.id, name: me.name, teamId: null, key: 'owner' };
    plan.name = (await get('SELECT name FROM organisations WHERE id = ?', org))!.name;
  } else {
    const ownerName = person();
    const made = await createOrganisation({ name: plan.name, code: plan.code, industry: plan.industry, ownerName, ownerEmail: `${slug(ownerName)}@${domain}`, planId: plan.plan }, 'ClaimsFlow (demo data)');
    org = made.id;
    seed.orgs.push(org);
    seed.users.push(made.ownerId);
    await run('DELETE FROM invitations WHERE user_id = ?', made.ownerId);
    await run('UPDATE users SET password_hash = ?, must_change_password = 0, created_at = ?, last_login_at = ? WHERE id = ?', hash, iso(orgCreated), iso(plan.idle ? ago(int(18, 24)) : ago(between(0, 1))), made.ownerId);
    await run('UPDATE organisations SET created_at = ?, trial_ends_at = ? WHERE id = ?', iso(orgCreated), plan.trialDays ? new Date(NOW + plan.trialDays * DAY).toISOString() : null, org);
    owner = { id: made.ownerId, name: ownerName, teamId: null, key: 'owner' };
    await setPlatformSetting(SEED_KEY, JSON.stringify(seed));
  }

  // 2. Teams and people.
  const rows: [string, ...unknown[]][] = [];
  const teams: { id: string; name: string }[] = [];
  for (const name of plan.teams) {
    const id = uuid();
    teams.push({ id, name });
    seed.teams.push(id);
    rows.push(['INSERT INTO teams (id, org_id, name, created_at) VALUES (?, ?, ?, ?)', id, org, name, iso(orgCreated)]);
  }
  const people: Person[] = [];
  const addPerson = async (key: string, title: string, teamId: string | null, managerId: string | null) => {
    const name = person();
    if (people.some((p) => p.name === name)) return addPerson(key, title, teamId, managerId);
    const id = uuid();
    const lastLogin = plan.idle ? ago(between(16, 40)) : chance(0.85) ? ago(between(0, 3)) : ago(between(4, 12));
    rows.push([
      `INSERT INTO users (id, org_id, email, name, role_id, team_id, manager_id, title, skills_json, capacity, available, password_hash, active, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, 1, ?, ?)`,
      id, org, `${slug(name)}.${int(1, 99)}@${domain}`, name, (await roleId(org, key)) ?? null, teamId, managerId, title, key === 'officer' ? pick([1, 1, 1, 0.8, 1.2]) : 1,
      chance(0.92) ? 1 : 0, hash, iso(orgCreated + between(0, 20) * DAY), iso(lastLogin),
    ]);
    seed.users.push(id);
    const p = { id, name, teamId, key };
    people.push(p);
    return p;
  };
  const manager = plan.people.manager ? await addPerson('manager', 'Head of operations', null, owner.id) : owner;
  const leaders: Person[] = [];
  for (let i = 0; i < plan.people.leaders; i++) {
    const team = teams[i % teams.length];
    const lead = await addPerson('team_leader', `${team.name} team leader`, team.id, manager.id);
    rows.push(['UPDATE teams SET lead_user_id = ? WHERE id = ?', lead.id, team.id]);
    leaders.push(lead);
  }
  const officers: Person[] = [];
  for (let i = 0; i < plan.people.officers; i++) {
    const team = teams[i % teams.length];
    const lead = leaders.find((l) => l.teamId === team.id) ?? manager;
    officers.push(await addPerson('officer', industry.words.officer.replace(/^./, (c) => c.toUpperCase()), team.id, lead.id));
  }
  const clerks: Person[] = [];
  for (let i = 0; i < plan.people.intake; i++) clerks.push(await addPerson('intake', 'Intake clerk', null, manager.id));
  if (plan.people.auditor) await addPerson('auditor', 'Internal auditor', null, owner.id);
  await flush(rows);
  const workers = officers.length ? officers : leaders;
  const byTeam = (teamId: string | null) => workers.filter((w) => w.teamId === teamId);

  // 3. Commercial settings in local money.
  await withOrg(org, async () => {
    const base = DEFAULT_COMMERCIAL(plan.industry);
    await retry(() => saveCommercialSettings({
      ...base, currency: 'N$',
      rateCard: plan.industry === 'legal'
        ? [{ key: 'partner', label: 'Partner', rate: 4200, cost: 1700 }, { key: 'senior', label: 'Senior associate', rate: 2900, cost: 1150 }, { key: 'associate', label: 'Associate', rate: 1900, cost: 760 }, { key: 'paralegal', label: 'Paralegal', rate: 850, cost: 330 }]
        : base.rateCard,
    }));
  });
  const commercial = await withOrg(org, () => commercialSettings(plan.industry));
  const pack = packFor(plan.industry);

  // 4. Vendors.
  const vp = vendorPack(plan.industry);
  const vendorNames: Record<string, string[]> = {
    insurance: ['Coastal Assessors', 'Precision Panel Beaters', 'Khomas Towing', 'Namib Loss Adjusters', 'AutoGlass Namibia', 'SureFind Investigations'],
    lending: ['Namib Valuers', 'Swakop Conveyancers', 'TransUnion Namibia', 'Northern Debt Recovery', 'Oshana Vehicle Inspections'],
    legal: ['Adv. Nangolo Chambers', 'Kunene Tracing Agents', 'Deputy Sheriff Windhoek', 'LinguaNam Translators', 'Forensic Accounting Partners'],
    customs: ['Trans-Kalahari Haulage', 'Walvis Cold Stores', 'SGS Inspection Walvis', 'PestAway Fumigation'],
    property: ['Fix-It Maintenance', 'BrightSpark Electrical', 'CleanSweep Services', 'Namib Valuers', 'SafeLock Locksmiths'],
    hiring: ['VerifyNow Background Checks', 'MedFit Occupational Health', 'Namib Skills Assessment'],
  };
  const vendors: { id: string; name: string; services: string[]; email: string }[] = [];
  for (const name of vendorNames[plan.industry]) {
    const email = `office@${slug(name).replace(/\./g, '')}.example`;
    let accountId = accounts.get(email);
    if (!accountId) {
      accountId = uuid();
      accounts.set(email, accountId);
      seed.accounts.push(accountId);
      await run('INSERT INTO vendor_accounts (id, email, name, password_hash, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?)', accountId, email, name, hash, iso(orgCreated), iso(ago(between(0, 6))));
    }
    const services = vp.services.filter(() => chance(0.4)).slice(0, 3);
    if (!services.length) services.push(pick(vp.services));
    const id = uuid();
    seed.vendors.push(id);
    vendors.push({ id, name, services, email });
    await run('INSERT INTO vendors (id, org_id, account_id, name, contact, email, phone, services_json, regions, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, org, accountId, name, person(), email, `+264 61 ${int(200, 499)} ${int(1000, 9999)}`, JSON.stringify(services), `${pick(TOWNS)}, ${pick(TOWNS)}`, chance(0.9) ? 'active' : 'paused', manager.name, iso(orgCreated + 5 * DAY));
  }

  await setPlatformSetting(SEED_KEY, JSON.stringify(seed));

  // 5. Files.
  const classes = await all('SELECT id, name FROM classes WHERE org_id = ? AND industry = ? ORDER BY name', org, plan.industry);
  const checklist = new Map<string, { doc_type: string; required: number }[]>();
  for (const k of classes) checklist.set(k.id, await all('SELECT doc_type, required FROM checklist_items WHERE class_id = ? ORDER BY position', k.id));
  const year = new Date().getUTCFullYear();
  // Start above every number already used, including files deleted since but still named in the audit trail.
  let seq = Number((await get('SELECT COALESCE(MAX(seq), 0) AS n FROM claims WHERE org_id = ?', org))!.n);
  for (const row of await all("SELECT claim_ref FROM audit WHERE org_id = ? AND claim_ref LIKE ?", org, `${plan.code}-%`)) seq = Math.max(seq, Number(String(row.claim_ref).split('-').pop()) || 0);
  const out: [string, ...unknown[]][] = [];
  const made: { id: string; ref: string; status: string; created: number; handed: number | null; assignee: Person | null; cls: string; value: number; name: string; email: string }[] = [];
  const window = Math.min(180, plan.ageDays);

  for (let n = 0; n < plan.files; n++) {
    // More recent files than old ones, and fewer at weekends.
    let age = window * Math.pow(rand(), 1.35);
    if ([0, 6].includes(new Date(NOW - age * DAY).getUTCDay()) && chance(0.6)) age = window * Math.pow(rand(), 1.35);
    const created = ago(age);
    const order = Object.keys(industry.checklists);
    const cls = weighted(classes.map((k) => { const i = Math.max(0, order.indexOf(k.name)); return [k, Math.max(1, (order.length - i) * (order.length - i))] as [Awaited<typeof classes>[number], number]; }));
    const id = uuid();
    seq += 1;
    const ref = `${plan.code}-${new Date(created).getUTCFullYear() || year}-${String(seq).padStart(5, '0')}`;
    const name = personFor(plan.industry);
    const email = `${slug(name)}${int(1, 99)}@example.com`;
    const value = valueFor(plan.industry, cls.name);

    // Where it is now, by age.
    const d = (NOW - created) / DAY;
    const status = d > 45
      ? weighted([['handed_over', 95], ['in_progress', 3], ['allocated', 1], ['validating', 1]])
      : d > 21
        ? weighted([['handed_over', 78], ['in_progress', 13], ['allocated', 5], ['validating', 4]])
        : d > 7
        ? weighted([['handed_over', 38], ['in_progress', 32], ['allocated', 14], ['validating', 11], ['ready', 3], ['intake', 2]])
        : weighted([['handed_over', 6], ['in_progress', 18], ['allocated', 26], ['validating', 30], ['ready', 10], ['intake', 10]]);
    const team = pick(teams);
    const assignee = ['allocated', 'in_progress', 'handed_over'].includes(status) ? pick(byTeam(team.id).length ? byTeam(team.id) : workers) : null;
    const assignedAt = assignee ? created + between(0.05, Math.min(2.5, d * 0.4)) * DAY : null;
    const handed = status === 'handed_over' ? Math.min(NOW - 3600_000, (assignedAt ?? created) + between(1, Math.min(28, Math.max(1.2, d - 0.5))) * DAY) : null;
    const source = weighted([['email', 55], ['Client self-service', 25], ['staff', 20]]);
    const creator = source === 'staff' ? pick([...clerks, ...workers]) : null;
    const items = checklist.get(cls.id) ?? [];

    out.push([
      `INSERT INTO claims (id, org_id, seq, ref, industry, class_id, claimant_name, contact_email, contact_phone, policy_number, vehicle_reg, loss_date, source, notes, portal_token,
        created_by, created_by_id, created_at, updated_at, team_id, assigned_to, assigned_at, assignment_reason, complexity, status, handed_over_at, analysis_status, analysed_at, summary_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, org, seq, ref, plan.industry, status === 'intake' && chance(0.6) ? null : cls.id, name, email, `+264 81 ${int(100, 999)} ${int(1000, 9999)}`,
      referenceFor[plan.industry](), subjectFor[plan.industry](), isoDay(created - between(1, 25) * DAY),
      source === 'email' ? (chance(0.7) ? pick(SENDERS[plan.industry]) : email.split('@')[1]) : source === 'staff' ? 'Walk-in' : source, source === 'email' ? `From email: ${pick(['New claim', 'Please assist', 'Documents attached', 'Application', 'Instruction', 'Urgent'])}` : '',
      createHash('sha256').update(id).digest('hex').slice(0, 32), creator?.name ?? (source === 'email' ? 'Email inbox' : source), creator?.id ?? null,
      iso(created), iso(handed ?? Math.min(NOW, created + between(0.1, Math.max(0.2, d)) * DAY)), team.id, assignee?.id ?? null, assignedAt ? iso(assignedAt) : null,
      assignee ? pick(['Least busy in the team', 'Matches their skills', 'Moved by the team leader', 'Round robin']) : '',
      value > 1_000_000 || chance(0.12) ? 'high' : value > 150_000 || chance(0.3) ? 'medium' : 'low',
      status === 'allocated' && chance(0.3) ? 'in_progress' : status, handed ? iso(handed) : null,
      status === 'intake' ? 'idle' : 'done', status === 'intake' ? null : iso(created + between(0.01, 0.2) * DAY),
      status === 'intake' ? null : JSON.stringify({
        overview: `${name} ${({ insurance: 'claims under', lending: 'applies with', legal: 'instructs the firm on', customs: 'ships under', property: 'applies for', hiring: 'starts with' } as Record<string, string>)[plan.industry]} ${cls.name.toLowerCase()}. ${status === 'validating' ? 'Some documents are still missing.' : 'The documents agree on the main details.'} The amount is ${moneyText(value)}.`,
        parties: [{ role: industry.fields.person.label, name }], dates: [{ label: industry.fields.event?.label ?? 'Date', value: isoDay(created - 3 * DAY), document_id: '' }],
        amounts: [{ label: industry.words.value, value: moneyText(value), document_id: '' }], quote_rows: [], next_steps: status === 'handed_over' ? [] : ['Check the flags', 'Confirm the amount with the client'],
      }),
    ]);

    // Documents: the checklist, less whatever a waiting file is missing.
    const docIds: string[] = [];
    if (status !== 'intake' || chance(0.4)) {
      const required = items.filter((i) => i.required);
      const missing = status === 'validating' ? new Set([...required].sort(() => rand() - 0.5).slice(0, int(1, 2)).map((i) => i.doc_type)) : new Set<string>();
      const wanted = items.filter((i) => (i.required ? !missing.has(i.doc_type) : chance(0.45)));
      if (!wanted.length) wanted.push({ doc_type: 'other', required: 0 });
      if (chance(0.25)) wanted.push({ doc_type: 'correspondence' in documentTypes ? 'correspondence' : 'other', required: 0 });
      for (const item of wanted) {
        const docId = uuid();
        docIds.push(docId);
        const label = documentTypes[item.doc_type] ?? 'Document';
        const filename = `${label} - ${name}.pdf`.replace(/[/\\]/g, '-');
        // Only two clients have unreadable scans, so the platform shows a mix of healthy and not.
        const failed = status !== 'handed_over' && ['ZAM', 'KAL'].includes(plan.code) && chance(0.012);
        const body = pdf(label, [`${industry.fields.person.label}: ${name}`, `${industry.words.File}: ${ref}`, `${industry.words.value}: ${moneyText(value)}`, `Date: ${isoDay(created)}`]);
        await retry(() => saveFile(docId, body));
        seed.documents.push(docId);
        const fields = [
          { key: 'full_name', label: industry.fields.person.label, value: name, page: 1, quote: name, confidence: 'high' },
          { key: industry.valueKeys[0], label: industry.words.value, value: moneyText(value * (chance(0.9) ? 1 : between(0.9, 1.15))), page: 1, quote: moneyText(value), confidence: pick(['high', 'high', 'medium']) },
          { key: 'document_date', label: 'Date', value: isoDay(created - between(0, 20) * DAY), page: 1, quote: '', confidence: 'high' },
        ];
        out.push([
          `INSERT INTO documents (id, org_id, claim_id, filename, mime, size, sha256, origin, status, error, doc_type, type_set_by, confidence, language, description, fields_json, created_at)
           VALUES (?, ?, ?, ?, 'application/pdf', ?, ?, ?, ?, ?, ?, 'ai', ?, 'en', ?, ?, ?)`,
          docId, org, id, filename, int(60_000, 3_800_000), createHash('sha256').update(body).digest('hex'), source === 'staff' ? 'upload' : source === 'email' ? 'email' : 'portal',
          failed ? 'failed' : 'done', failed ? 'The scan is too blurred to read. A person needs to open it.' : '', failed ? null : item.doc_type, pick(['high', 'high', 'medium']),
          failed ? '' : `${label} for ${name}.`, failed ? '[]' : JSON.stringify(fields), iso(created + between(0, Math.min(3, d)) * DAY),
        ]);
      }
    }
    // Flags.
    if (docIds.length && chance(status === 'handed_over' ? 0.22 : 0.3)) {
      for (const [title, detail] of [pick(FLAGS[plan.industry]), ...(chance(0.25) ? [pick(FLAGS[plan.industry])] : [])]) {
        const open = status !== 'handed_over' && chance(0.75);
        out.push([
          'INSERT OR IGNORE INTO flags (id, claim_id, key, origin, severity, title, detail, document_ids, status, note, resolved_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          uuid(), id, `demo:${slug(title)}`, pick(['ai', 'rule']), chance(0.6) ? 'attention' : 'note', title, detail, JSON.stringify(docIds.slice(0, 2)),
          open ? 'open' : pick(['resolved', 'dismissed']), open ? '' : pick(['Checked with the client, it is fine.', 'Corrected copy received.', 'Explained by the broker.']),
          open ? null : (assignee?.name ?? manager.name), iso(created + 0.1 * DAY),
        ]);
      }
    }
    if (plan.id === 'org_default') seed.claims.push(id);
    made.push({ id, ref, status, created, handed, assignee, cls: cls.name, value, name, email });

    // The trail.
    auditRow(org, iso(created), creator?.name ?? 'Email inbox', creator?.id ?? null, `Opened ${industry.words.file}`, ref);
    if (assignee && assignedAt) auditRow(org, iso(assignedAt), 'ClaimsFlow', null, 'Allocated', ref, `To ${assignee.name}`);
    if (handed) auditRow(org, iso(handed), assignee?.name ?? manager.name, assignee?.id ?? null, 'Handed over', ref);
    if (out.length > 600) {
      await flush(out);
      await flush(audits);
    }
  }
  await flush(out);
  await flush(audits);
  await setPlatformSetting(SEED_KEY, JSON.stringify(seed));

  // 6. Stage, what is missing, counts and due dates, worked out by the app's own rules.
  await withOrg(org, async () => {
    // Turnaround targets on, so files have due dates and some are late.
    await retry(() => saveDeadlineSettings({ ...DEFAULT_DEADLINES, enabled: true, defaultHours: 240 }));
    for (let i = 0; i < made.length; i += 200) {
      const part = made.slice(i, i + 200);
      const facts = await factsFor(part.map((m) => m.id), org);
      const updates: [string, ...unknown[]][] = [];
      for (const m of part) {
        const claim = (await get('SELECT * FROM claims WHERE id = ?', m.id))!;
        const stage = stageFrom(claim, facts);
        const missing = checklistFrom(claim, facts).filter((item) => item.required && !item.documentIds.length).map((item) => item.label);
        updates.push(['UPDATE claims SET stage = ?, missing_json = ?, document_count = ?, open_flags = ?, reference_norm = upper(replace(policy_number, \'-\', \'\')), subject_norm = upper(replace(vehicle_reg, \' \', \'\')) WHERE id = ?',
          stage, JSON.stringify(missing), (facts.docs.get(m.id) ?? []).length, (facts.flags.get(m.id) ?? []).length, m.id]);
      }
      await batch(updates);
      const rules = await deadlineSettings();
      for (const m of part) {
        const claim = (await get('SELECT * FROM claims WHERE id = ?', m.id))!;
        if (m.status === 'handed_over') await run('UPDATE claims SET due_at = ? WHERE id = ?', dueFor(claim, rules), m.id);
        else await retry(() => refreshDue(claim));
      }
    }
  });

  // 7. Work on the files: notes, tasks, requests, decisions, offers, bills, outside work.
  const open = made.filter((m) => m.status !== 'handed_over');
  for (const m of made) {
    const who = m.assignee ?? pick(workers);
    if (chance(m.status === 'handed_over' ? 0.25 : 0.45)) {
      for (let k = 0; k < int(1, 3); k++) {
        const at = m.created + between(0.1, Math.max(0.2, ((m.handed ?? NOW) - m.created) / DAY)) * DAY;
        out.push(['INSERT INTO notes (id, org_id, claim_id, author_id, author, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', uuid(), org, m.id, who.id, who.name, pick(NOTES), iso(at)]);
      }
    }
    if (chance(m.status === 'handed_over' ? 0.15 : 0.35)) {
      const due = m.created + between(1, 14) * DAY;
      const done = m.status === 'handed_over' || (due < NOW && chance(0.6));
      out.push(['INSERT INTO tasks (id, org_id, claim_id, title, assignee_id, due_at, done_at, done_by, created_by_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        uuid(), org, m.id, pick(TASKS), who.id, iso(due), done ? iso(Math.min(NOW - 60_000, due - between(-1, 1) * DAY)) : null, done ? who.name : null, who.id, who.name, iso(m.created + 0.2 * DAY)]);
    }
    if (m.status === 'validating') {
      const c = (await get('SELECT missing_json FROM claims WHERE id = ?', m.id))!;
      const missing = JSON.parse(c.missing_json) as string[];
      if (missing.length) {
        const sent = (NOW - m.created) / DAY > 2 && chance(0.7);
        const status = sent ? 'sent' : chance(0.6) ? 'draft' : 'approved';
        out.push([
          `INSERT INTO document_requests (id, org_id, claim_id, items_json, recipient, subject, body, status, created_by, approved_by, sent_at, via, reminders_sent, last_reminder_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ClaimsFlow', ?, ?, ?, ?, ?, ?, ?)`,
          uuid(), org, m.id, JSON.stringify(missing), m.email, `Documents still needed for ${m.ref}`,
          `Dear ${m.name},\n\nThank you for your ${industry.words.file}. To carry on we still need:\n${missing.map((x) => `- ${x}`).join('\n')}\n\nYou can add them on your private page.\n\nKind regards`,
          status, status === 'draft' ? null : pick(leaders.length ? leaders : [manager]).name, sent ? iso(m.created + 1.2 * DAY) : null, sent ? 'email' : '',
          sent && chance(0.4) ? 1 : 0, null, iso(m.created + 0.2 * DAY), iso(m.created + 0.3 * DAY),
        ]);
      }
    }
    // Decisions, where a file is decided rather than priced.
    if (['insurance', 'lending', 'hiring'].includes(plan.industry) && (m.status === 'handed_over' || (m.status === 'in_progress' && chance(0.25)))) {
      const outcome = weighted([['approve', 70], ['partial', 12], ['decline', 15], ['refer', 3]] as [string, number][]);
      const pending = m.status === 'in_progress';
      const amount = outcome === 'decline' || outcome === 'refer' ? 0 : roundTo(m.value * (outcome === 'partial' ? between(0.5, 0.85) : between(0.9, 1)), 50);
      const approver = pick(leaders.length ? leaders : [manager]);
      out.push([
        `INSERT INTO decisions (id, org_id, claim_id, outcome, amount, note, status, requested_by_id, requested_by, decided_by_id, decided_by, decided_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uuid(), org, m.id, outcome, amount, pick(['In line with the documents.', 'Within the policy terms.', 'See the assessor report.', 'Affordability confirmed.', '']), pending ? 'pending' : 'approved',
        who.id, who.name, pending ? null : approver.id, pending ? null : approver.name, pending ? null : iso((m.handed ?? NOW) - 0.3 * DAY), iso((m.handed ?? NOW) - 0.6 * DAY),
      ]);
    }
    // Offers, priced by the real calculator.
    if (m.status !== 'validating' && m.status !== 'intake' && chance(plan.industry === 'insurance' ? 0.3 : 0.55)) {
      const body = offerBody(pack.calc, m, pack);
      const worked = work(pack.calc, body, { settings: commercial, volumeDiscount: 0, makerLimit: null });
      const rounds = weighted([[1, 60], [2, 30], [3, 10]]);
      const final = m.status === 'handed_over' ? weighted([['accepted', 70], ['declined', 20], ['withdrawn', 10]]) : weighted([['sent', 35], ['countered', 25], ['accepted', 15], ['approval', 10], ['draft', 15]]);
      let total = worked.total;
      for (let r = 1; r <= rounds; r++) {
        const last = r === rounds;
        const status = last ? final : 'superseded';
        const madeAt = m.created + (0.5 + r * between(0.5, 3)) * DAY;
        const sentAt = ['draft', 'approval'].includes(status) ? null : madeAt + 0.2 * DAY;
        const responded = ['accepted', 'declined', 'countered', 'superseded'].includes(status) ? (sentAt ?? madeAt) + between(0.5, 4) * DAY : null;
        const counter = status === 'superseded' || status === 'countered' ? roundTo(total * between(0.82, 0.95), 100) : null;
        const cost = worked.cost === null ? null : worked.cost * (total / worked.total);
        out.push([
          `INSERT INTO offers (id, org_id, claim_id, round, status, body_json, worked_json, total, cost, margin, guard_ok, guard_reason, made_by_id, made_by, approved_by, approved_at, sent_at, valid_until, response, client_amount, client_note, client_name, responded_via, responded_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uuid(), org, m.id, r, status, JSON.stringify(body), JSON.stringify({ ...worked, total }), total, cost, cost === null || !total ? worked.margin : Math.round(((total - cost) / total) * 10000) / 100,
          worked.guard.ok ? 1 : 0, worked.guard.reason, who.id, who.name, worked.guard.ok ? null : manager.name, worked.guard.ok ? null : iso(madeAt + 0.1 * DAY),
          sentAt ? iso(sentAt) : null, sentAt ? iso(sentAt + 30 * DAY) : null,
          status === 'superseded' ? 'countered' : ['accepted', 'declined', 'countered'].includes(status) ? status : null, counter, counter ? pick(['Can you do better on the fee?', 'Our budget is lower.', 'Please reconsider the amount.']) : '',
          responded ? m.name : '', responded ? 'client' : null, responded ? iso(responded) : null, iso(madeAt), iso(responded ?? madeAt),
        ]);
        if (counter && !last) total = roundTo((total + counter) / 2, 100);
      }
      if (plan.industry === 'legal' && (final === 'accepted' || m.status === 'in_progress')) {
        const parts = int(1, 3);
        const share = (final === 'accepted' && m.status === 'handed_over' ? between(0.88, 1.03) : between(0.3, 0.7)) / parts;
        for (let b = 0; b < parts; b++) {
          const amount = roundTo(total * share, 100);
          out.push(['INSERT INTO bills (id, org_id, claim_id, amount, written_off, note, billed_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            uuid(), org, m.id, amount, chance(0.3) ? roundTo(amount * between(0.02, 0.1), 50) : 0, `INV-${int(10000, 99999)}`, iso(Math.min(NOW - DAY, m.created + (5 + b * 20) * DAY)), who.name]);
        }
      }
    }
    // Outside work.
    if (vendors.length && m.status !== 'intake' && m.status !== 'validating' && chance(0.18)) {
      const v = pick(vendors);
      const sentAt = m.created + between(0.5, 3) * DAY;
      const ageNow = (NOW - sentAt) / DAY;
      const status = m.status === 'handed_over' ? weighted([['completed', 85], ['cancelled', 8], ['declined', 7]]) : ageNow < 1.5 ? 'sent' : weighted([['accepted', 25], ['in_progress', 30], ['submitted', 30], ['completed', 15]]);
      const accepted = status !== 'sent' && status !== 'declined' ? sentAt + between(0.1, 1) * DAY : null;
      const submitted = ['submitted', 'completed'].includes(status) && accepted ? Math.min(NOW - 3600_000, accepted + between(1, 9) * DAY) : null;
      const quote = roundTo(between(1500, 25000), 50);
      const invoiceStatus = status === 'completed' ? weighted([['paid', 60], ['approved', 25], ['submitted', 10], ['none', 5]]) : status === 'submitted' ? weighted([['submitted', 50], ['none', 50]]) : 'none';
      out.push([
        `INSERT INTO jobs (id, org_id, claim_id, vendor_id, service, instructions, due_at, status, shared_docs_json, vendor_note, quote_amount, invoice_amount, invoice_note, invoice_status, rating, rating_note, created_by, created_by_id, accepted_at, submitted_at, completed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uuid(), org, m.id, v.id, pick(v.services), pick(['Please attend as soon as you can.', 'Report with photos, please.', 'Urgent: the client is waiting.', 'Standard turnaround.']),
        iso(sentAt + int(3, 10) * DAY), status, accepted ? pick(['On it.', 'Booked for Thursday.', '']) : '', accepted ? quote : null,
        invoiceStatus === 'none' ? null : roundTo(quote * between(0.95, 1.1), 50), invoiceStatus === 'none' ? '' : `INV ${int(1000, 9999)}`, invoiceStatus,
        status === 'completed' ? weighted([[5, 45], [4, 35], [3, 14], [2, 6]]) : null, status === 'completed' ? pick(['Quick and thorough.', 'Good report.', 'A bit late.', '']) : '',
        who.name, who.id, accepted ? iso(accepted) : null, submitted ? iso(submitted) : null, status === 'completed' && submitted ? iso(Math.min(NOW - 60_000, submitted + DAY)) : null, iso(sentAt), iso(submitted ?? accepted ?? sentAt),
      ]);
    }
    if (out.length > 600) await flush(out);
  }
  await flush(out);

  // 8. Intake: a few emails waiting for a person, and many sorted automatically.
  for (let k = 0; k < (plan.files > 200 ? 9 : 3); k++) {
    const candidates = [pick(open), pick(open)].filter(Boolean).map((c, i) => ({ claimId: c.id, ref: c.ref, name: c.name, score: i ? 35 : 60, reasons: i ? ['Same sender'] : ['Same reference number', 'Same sender'] }));
    const id = uuid();
    seed.inbound.push(id);
    out.push([
      `INSERT INTO inbound (id, org_id, channel, sender, subject, snippet, classification, confidence, reasons_json, candidates_json, status, created_at)
       VALUES (?, ?, 'email', ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)`,
      id, org, `${slug(person())}@example.com`, pick(['Re: my documents', 'Follow up', 'Additional information', 'Fwd: scan', 'Question about my file', 'New documents']),
      pick(['Good day, please find attached the documents you asked for.', 'Hi, I am sending the outstanding copy. Kind regards', 'Please confirm you received this.']),
      pick(['unsure', 'correspondence']), pick(['low', 'medium']), JSON.stringify(['No reference in the subject', 'The sender has more than one open file']), JSON.stringify(candidates), iso(ago(between(0, 2))),
    ]);
  }
  for (const m of made.slice(-Math.min(made.length, 60))) {
    const id = uuid();
    seed.inbound.push(id);
    out.push([`INSERT INTO inbound (id, org_id, channel, sender, subject, classification, confidence, reasons_json, claim_id, status, created_at) VALUES (?, ?, 'email', ?, ?, ?, 'high', ?, ?, 'auto', ?)`,
      id, org, m.email, `${m.ref} documents`, chance(0.5) ? 'new_file' : 'correspondence', JSON.stringify(['The reference is in the subject']), m.id, iso(m.created)]);
  }
  await flush(out);

  // 9. Legal extras: walls and volume terms.
  if (plan.industry === 'legal') {
    const big = made.filter((m) => COMPANIES.includes(m.name)).map((m) => m.name);
    const clientsByCount = [...new Set(big)].sort((a, b) => big.filter((x) => x === b).length - big.filter((x) => x === a).length);
    for (const name of clientsByCount.slice(0, 3)) {
      await run('INSERT OR IGNORE INTO client_terms (id, org_id, client_key, name, tiers_json, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', uuid(), org, name.toLowerCase(), name,
        JSON.stringify([{ from: 0, pct: 0 }, { from: 250000, pct: 5 }, { from: 1000000, pct: 10 }]), 'Panel agreement 2027', iso(orgCreated));
    }
    const walled = clientsByCount[4];
    if (walled) {
      await run('INSERT INTO walls (id, org_id, name, client_key, client_name, members_json, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', uuid(), org, `${walled} wall`, walled.toLowerCase(), walled,
        JSON.stringify([owner.id, manager.id, leaders[0]?.id, officers[0]?.id].filter(Boolean)), 'The firm acted for the other side last year.', owner.name, iso(ago(60)));
    }
  }

  // 10. Usage and invoices, from the files that were made.
  if (plan.id !== 'org_default') {
    const months = new Map<string, { files: number; docs: number }>();
    for (const row of await all("SELECT substr(created_at, 1, 7) AS m, COUNT(*) AS n FROM claims WHERE org_id = ? GROUP BY m", org)) months.set(row.m, { files: Number(row.n), docs: 0 });
    for (const row of await all("SELECT substr(created_at, 1, 7) AS m, COUNT(*) AS n FROM documents WHERE org_id = ? GROUP BY m", org)) months.set(row.m, { ...(months.get(row.m) ?? { files: 0 }), docs: Number(row.n) });
    const planRow = (await get('SELECT * FROM plans WHERE id = ?', plan.plan))!;
    const limits = JSON.parse(planRow.limits_json) as { files?: number; documents?: number };
    const over = JSON.parse(planRow.overage_json) as { file?: number; document?: number };
    const current = new Date().toISOString().slice(0, 7);
    let invoiceSeq = Number((await get('SELECT COUNT(*) AS n FROM invoices'))!.n);
    for (const [month, use] of [...months].sort()) {
      const docs = use.docs;
      out.push(['INSERT OR REPLACE INTO usage (org_id, month, metric, n) VALUES (?, ?, ?, ?)', org, month, 'ai_calls', Math.round(docs * 1.25 + use.files)]);
      out.push(['INSERT OR REPLACE INTO usage (org_id, month, metric, n) VALUES (?, ?, ?, ?)', org, month, 'ai_input_tokens', Math.round(docs * between(7000, 11000))]);
      out.push(['INSERT OR REPLACE INTO usage (org_id, month, metric, n) VALUES (?, ?, ?, ?)', org, month, 'ai_output_tokens', Math.round(docs * between(700, 1100))]);
      out.push(['INSERT OR REPLACE INTO usage (org_id, month, metric, n) VALUES (?, ?, ?, ?)', org, month, 'emails', use.files * int(2, 4)]);
      if (plan.plan === 'plan_enterprise') out.push(['INSERT OR REPLACE INTO usage (org_id, month, metric, n) VALUES (?, ?, ?, ?)', org, month, 'api_calls', int(4000, 12000)]);
      if (month === current || plan.trialDays) continue;
      const lines = [{ label: `${planRow.name} plan, ${month}`, quantity: 1, unit: Number(planRow.price), amount: Number(planRow.price) }];
      const extraFiles = limits.files ? Math.max(0, use.files - limits.files) : 0;
      const extraDocs = limits.documents ? Math.max(0, docs - limits.documents) : 0;
      if (extraFiles && over.file) lines.push({ label: `Files beyond ${limits.files}`, quantity: extraFiles, unit: over.file, amount: Math.round(extraFiles * over.file * 100) / 100 });
      if (extraDocs && over.document) lines.push({ label: `Documents beyond ${limits.documents}`, quantity: extraDocs, unit: over.document, amount: Math.round(extraDocs * over.document * 100) / 100 });
      const total = Math.round(lines.reduce((s, l) => s + l.amount, 0) * 100) / 100;
      const [y, mo] = month.split('-').map(Number);
      const issued = Date.UTC(y, mo, 1, 6);
      const lastMonth = month === new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
      const status = lastMonth ? (plan.idle ? 'sent' : chance(0.7) ? 'paid' : 'sent') : 'paid';
      invoiceSeq += 1;
      out.push(['INSERT INTO invoices (id, org_id, number, period, lines_json, total, currency, status, issued_at, due_at, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        uuid(), org, `CF-${month.replace('-', '')}-${String(invoiceSeq).padStart(4, '0')}`, month, JSON.stringify(lines), total, 'USD', status, iso(issued),
        new Date(status === 'sent' && !plan.idle ? NOW + int(3, 9) * DAY : issued + 14 * DAY).toISOString(), status === 'paid' ? iso(issued + int(2, 12) * DAY) : null]);
    }
    await flush(out);
    if (plan.idle || plan.code === 'KAL') {
      for (let k = 0; k < (plan.idle ? 3 : 1); k++) {
        await run('INSERT INTO platform_errors (org_id, at, route, message) VALUES (?, ?, ?, ?)', org, iso(NOW - between(0.05, 0.9) * DAY),
          pick(['POST /api/claims/:id/documents', 'GET /api/reports', 'POST /api/inbox/check', 'GET /api/claims']), pick(['SQLITE_BUSY: database is locked', 'Timed out reading from the mail server', 'Request body too large', 'The AI took too long to answer']));
      }
    }
  }
  const counts = await get('SELECT (SELECT COUNT(*) FROM claims WHERE org_id = ?) AS f, (SELECT COUNT(*) FROM documents WHERE org_id = ?) AS d, (SELECT COUNT(*) FROM users WHERE org_id = ?) AS u', org, org, org);
  summary.push(`${plan.name} (${plan.industry}): ${counts!.f} files, ${counts!.d} documents, ${counts!.u} people, ${vendors.length} vendors`);
  console.log(summary.at(-1));
  await setPlatformSetting(SEED_KEY, JSON.stringify(seed));
}

function offerBody(calc: Calc, m: { value: number; cls: string }, pack: ReturnType<typeof packFor>): OfferBody {
  const v = m.value;
  switch (calc) {
    case 'phases': {
      const template: Phase[] = pack.phases?.[m.cls] ?? Object.values(pack.phases ?? {})[0] ?? [];
      const scale = between(0.7, 1.5);
      return {
        phases: template.map((p) => ({ name: p.name, hours: Object.fromEntries(Object.entries(p.hours).map(([k, h]) => [k, Math.round(h * scale * 2) / 2])) })),
        terms: { feeType: pick(['fixed', 'capped', 'estimate']), discount: pick([0, 0, 5, 10]), disbursements: roundTo(between(2000, 45000), 500) },
        included: pack.clauses?.included.slice(0, 2), excluded: pack.clauses?.excluded.slice(0, 1), assumptions: pack.clauses?.assumptions.slice(0, 2),
      };
    }
    case 'settlement': {
      const lines: Line[] = pack.lines.map((l) => ({ ...l }));
      lines[0].amount = v;
      lines[1].amount = roundTo(v * between(0.05, 0.1), 50);
      if (chance(0.3)) lines[2].amount = roundTo(v * between(0.03, 0.12), 50);
      if (chance(0.2)) lines[3].amount = roundTo(v * between(0.02, 0.06), 50);
      return { lines };
    }
    case 'loan': return { terms: { principal: v, rate: Math.round(between(10.5, 24) * 4) / 4, months: m.cls === 'Home loan' ? pick([120, 180, 240]) : m.cls === 'Vehicle finance' ? pick([48, 60, 72]) : pick([12, 24, 36, 48]), fee: roundTo(v * 0.01, 50), income: roundTo(between(9000, 85000), 500) } };
    case 'landed': return { terms: { value: v, dutyRate: pick([0, 10, 15, 20, 25]), vatRate: 15, excise: chance(0.3) ? roundTo(v * 0.05, 100) : 0, agencyFee: roundTo(between(1800, 6500), 50), disbursements: roundTo(between(2500, 22000), 100) } };
    case 'lease': {
      const asking = m.cls === 'Property sale' ? roundTo(between(6000, 30000), 50) : v;
      return { terms: { asking, rent: roundTo(asking * between(0.9, 1), 50), months: pick([12, 12, 24, 36]), escalation: pick([7, 8, 10]), depositMonths: pick([1, 2, 2, 3]), income: roundTo(asking * between(2.2, 5), 500) } };
    }
    default: return { terms: { salary: v, bandMax: roundTo(v * between(1.05, 1.3), 1000), bonus: pick([0, 5, 10, 13]), benefits: roundTo(v * between(0.08, 0.18), 500) } };
  }
}

console.log(`\nDone. Every demo person and vendor signs in with the password: ${PASSWORD}`);
console.log('Your own login is unchanged. Remove all of it with: node --disable-warning=ExperimentalWarning scripts/demo-data.ts --remove');
