import type { Client, InStatement } from '@libsql/client';
import { DEFAULT_INDUSTRY, industries } from './industries.ts';
import { starterRoles } from './permissions.ts';

/**
 * Numbered changes to the database, each applied once, in order. Each runs as one transaction that starts by recording
 * its own number, so when two copies of the app start together only one applies it and the other's attempt rolls back.
 * SQLite cannot drop a constraint, so a table that needs one changed is rebuilt; its dependent rows are kept aside first,
 * because the database deletes them along with the old table.
 */
const DEFAULT_ORG = 'org_default';
type Migration = (client: Client) => Promise<InStatement[]>;

const stamp = () => new Date().toISOString();

/** Everything a new organisation starts with: its industry's checklists and the starter roles. Used here and in orgs.ts. */
export function organisationSeed(orgId: string, industryId: string): InStatement[] {
  const industry = industries[industryId] ?? industries[DEFAULT_INDUSTRY];
  // Approval limits came later (migration 3), so they are set after the roles rather than inside roleSeed.
  const limits = starterRoles(industry).filter((role) => role.limit != null)
    .map((role): InStatement => ({ sql: 'UPDATE roles SET approval_limit = ? WHERE org_id = ? AND key = ?', args: [role.limit!, orgId, role.key] }));
  return [...checklistSeed(orgId, industryId), ...roleSeed(orgId, industryId), ...limits];
}

/** An industry's starting checklists, the first time an organisation uses that industry. */
export function checklistSeed(orgId: string, industryId: string): InStatement[] {
  const industry = industries[industryId] ?? industries[DEFAULT_INDUSTRY];
  const statements: InStatement[] = [];
  for (const [name, items] of Object.entries(industry.checklists)) {
    const classId = crypto.randomUUID();
    statements.push({ sql: 'INSERT INTO classes (id, org_id, name, industry) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', args: [classId, orgId, name, industry.id] });
    items.forEach((item, position) =>
      statements.push({
        sql: 'INSERT INTO checklist_items (class_id, doc_type, required, position) SELECT id, ?, ?, ? FROM classes WHERE org_id = ? AND industry = ? AND name = ? ON CONFLICT DO NOTHING',
        args: [item.type, item.required ? 1 : 0, position, orgId, industry.id, name],
      }),
    );
  }
  statements.push({ sql: "INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING", args: [`o:${orgId}:seeded:${industry.id}`] });
  return statements;
}

export function roleSeed(orgId: string, industryId: string): InStatement[] {
  const industry = industries[industryId] ?? industries[DEFAULT_INDUSTRY];
  const statements: InStatement[] = [];
  for (const role of starterRoles(industry)) {
    statements.push({
      sql: `INSERT INTO roles (id, org_id, key, name, description, permissions_json, scope, classes_json, hidden_fields_json, is_system, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?) ON CONFLICT DO NOTHING`,
      args: [crypto.randomUUID(), orgId, role.key, role.name, role.description, JSON.stringify(role.permissions), role.scope, JSON.stringify(role.hidden), role.key === 'owner' ? 1 : 0, stamp()],
    });
  }
  return statements;
}

const MIGRATIONS: [number, Migration][] = [
  // 1. Organisations, roles and teams, and everything the intake, request and allocation work needs.
  [1, async (client) => {
    const oldIndustry = (await client.execute("SELECT value FROM settings WHERE key = 'industry'")).rows[0]?.value as string | undefined;
    const industryId = oldIndustry && industries[oldIndustry] ? oldIndustry : DEFAULT_INDUSTRY;
    const hasClasses = Boolean((await client.execute('SELECT 1 FROM classes LIMIT 1')).rows.length);
    const add = (table: string, column: string, type: string) => `ALTER TABLE ${table} ADD COLUMN ${column} ${type}`;
    const statements: InStatement[] = [
      'PRAGMA defer_foreign_keys = ON',
      `CREATE TABLE organisations (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT UNIQUE NOT NULL, industry TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
      )`,
      { sql: 'INSERT INTO organisations (id, name, code, industry, created_at) VALUES (?, ?, ?, ?, ?)', args: [DEFAULT_ORG, process.env.ORG_NAME || 'My organisation', 'CF', industryId, stamp()] },
      // Settings now belong to an organisation. The two platform keys stay as they are.
      `UPDATE settings SET key = 'o:${DEFAULT_ORG}:' || key WHERE key NOT IN ('first_manager', 'seeded') AND key NOT LIKE 'o:%'`,

      // Users: the old CHECK allowed only two roles. Rebuilt, keeping sessions aside.
      'CREATE TABLE _sessions_keep AS SELECT * FROM sessions',
      `CREATE TABLE users_new (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL DEFAULT '${DEFAULT_ORG}', email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT '',
        role_id TEXT, team_id TEXT, manager_id TEXT, title TEXT NOT NULL DEFAULT '', skills_json TEXT NOT NULL DEFAULT '[]',
        capacity REAL NOT NULL DEFAULT 1, available INTEGER NOT NULL DEFAULT 1, platform_admin INTEGER NOT NULL DEFAULT 0,
        must_change_password INTEGER NOT NULL DEFAULT 0, last_login_at TEXT, last_assigned_at TEXT,
        password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
      )`,
      'INSERT INTO users_new (id, email, name, role, password_hash, active, created_at) SELECT id, email, name, role, password_hash, active, created_at FROM users',
      'DROP TABLE users',
      'ALTER TABLE users_new RENAME TO users',
      'INSERT INTO sessions SELECT * FROM _sessions_keep',
      'DROP TABLE _sessions_keep',
      'CREATE INDEX users_org ON users(org_id, active)',

      // File types (checklists) are unique within an organisation, not across all of them.
      // Files point at their type, so dropping the old table leaves deferred foreign key breaks. Putting the rows back into
      // the table under its final name, after the rename, is what clears them; copying them in before the rename does not.
      'CREATE TABLE _checklist_keep AS SELECT * FROM checklist_items',
      'CREATE TABLE _classes_keep AS SELECT * FROM classes',
      `CREATE TABLE classes_new (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL DEFAULT '${DEFAULT_ORG}', name TEXT NOT NULL, industry TEXT NOT NULL DEFAULT 'insurance',
        UNIQUE (org_id, industry, name)
      )`,
      'DROP TABLE classes',
      'ALTER TABLE classes_new RENAME TO classes',
      'INSERT INTO classes (id, name, industry) SELECT id, name, industry FROM _classes_keep',
      'DROP TABLE _classes_keep',
      'DELETE FROM checklist_items',
      'INSERT INTO checklist_items SELECT * FROM _checklist_keep',
      'DROP TABLE _checklist_keep',

      `CREATE TABLE roles (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, key TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        permissions_json TEXT NOT NULL DEFAULT '[]', scope TEXT NOT NULL DEFAULT 'own', classes_json TEXT NOT NULL DEFAULT '[]',
        hidden_fields_json TEXT NOT NULL DEFAULT '[]', is_system INTEGER NOT NULL DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL,
        UNIQUE (org_id, name)
      )`,
      `CREATE TABLE teams (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, parent_team_id TEXT, lead_user_id TEXT, created_at TEXT NOT NULL,
        UNIQUE (org_id, name)
      )`,
      `CREATE TABLE invitations (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
      )`,

      // Files: who has them, how hard they are, and where they stand, stored so lists can filter in SQL.
      add('claims', 'org_id', `TEXT NOT NULL DEFAULT '${DEFAULT_ORG}'`),
      add('claims', 'team_id', 'TEXT'),
      add('claims', 'assigned_to', 'TEXT'),
      add('claims', 'assigned_at', 'TEXT'),
      add('claims', 'assignment_reason', "TEXT NOT NULL DEFAULT ''"),
      add('claims', 'complexity', "TEXT NOT NULL DEFAULT 'low'"),
      add('claims', 'status', "TEXT NOT NULL DEFAULT 'intake'"),
      add('claims', 'stage', "TEXT NOT NULL DEFAULT 'new'"),
      add('claims', 'missing_json', "TEXT NOT NULL DEFAULT '[]'"),
      add('claims', 'open_flags', 'INTEGER NOT NULL DEFAULT 0'),
      add('claims', 'document_count', 'INTEGER NOT NULL DEFAULT 0'),
      add('claims', 'created_by_id', 'TEXT'),
      add('claims', 'reference_norm', "TEXT NOT NULL DEFAULT ''"),
      add('claims', 'subject_norm', "TEXT NOT NULL DEFAULT ''"),
      add('claims', 'duplicate_of', 'TEXT'),
      add('documents', 'org_id', `TEXT NOT NULL DEFAULT '${DEFAULT_ORG}'`),
      add('audit', 'org_id', `TEXT NOT NULL DEFAULT '${DEFAULT_ORG}'`),
      add('audit', 'actor_id', 'TEXT'),
      add('audit', 'entity', "TEXT NOT NULL DEFAULT ''"),
      add('emails_seen', 'org_id', `TEXT NOT NULL DEFAULT '${DEFAULT_ORG}'`),

      // Everything that arrives from outside, and what was decided about it.
      `CREATE TABLE inbound (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, channel TEXT NOT NULL, sender TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '',
        snippet TEXT NOT NULL DEFAULT '', message_id TEXT NOT NULL DEFAULT '', in_reply_to TEXT NOT NULL DEFAULT '',
        classification TEXT NOT NULL, confidence TEXT NOT NULL DEFAULT 'low', reasons_json TEXT NOT NULL DEFAULT '[]',
        claim_id TEXT, candidates_json TEXT NOT NULL DEFAULT '[]', files_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL, resolved_by TEXT, resolved_at TEXT, created_at TEXT NOT NULL
      )`,
      'CREATE INDEX inbound_org ON inbound(org_id, status, created_at)',
      'CREATE INDEX inbound_claim ON inbound(claim_id)',
      // Message-IDs of what ClaimsFlow sent, so a reply finds its file by its thread.
      'CREATE TABLE outgoing (message_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL, at TEXT NOT NULL)',
      `CREATE TABLE document_requests (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
        items_json TEXT NOT NULL DEFAULT '[]', recipient TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft', edited INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL DEFAULT '', approved_by TEXT, sent_at TEXT,
        via TEXT NOT NULL DEFAULT '', reminders_sent INTEGER NOT NULL DEFAULT 0, last_reminder_at TEXT, fulfilled_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      'CREATE INDEX requests_org ON document_requests(org_id, status, updated_at)',
      'CREATE INDEX requests_claim ON document_requests(claim_id)',

      'CREATE INDEX claims_org_status ON claims(org_id, industry, status, updated_at)',
      'CREATE INDEX claims_org_stage ON claims(org_id, industry, stage)',
      'CREATE INDEX claims_org_updated ON claims(org_id, industry, updated_at)',
      'CREATE INDEX claims_assigned ON claims(org_id, assigned_to, status)',
      'CREATE INDEX claims_team ON claims(org_id, team_id)',
      'CREATE INDEX claims_reference ON claims(org_id, reference_norm)',
      'CREATE INDEX claims_subject ON claims(org_id, subject_norm)',
      'CREATE INDEX claims_seq ON claims(org_id, seq)',
      'CREATE INDEX documents_org ON documents(org_id, status, created_at)',
      'CREATE INDEX documents_sha ON documents(sha256)',
      'CREATE INDEX flags_claim ON flags(claim_id, status)',
      'CREATE INDEX audit_org ON audit(org_id, id)',
      'CREATE INDEX audit_ref ON audit(org_id, claim_ref)',
    ];
    // A brand-new database gets the default organisation's checklists; an existing one keeps its own.
    if (!hasClasses) statements.push(...checklistSeed(DEFAULT_ORG, industryId));
    else statements.push({ sql: "INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT(key) DO NOTHING", args: [`o:${DEFAULT_ORG}:seeded:${industryId}`] });
    statements.push(...roleSeed(DEFAULT_ORG, industryId));
    statements.push(
      `UPDATE users SET role_id = (SELECT id FROM roles WHERE org_id = '${DEFAULT_ORG}' AND key = CASE users.role WHEN 'manager' THEN 'owner' ELSE 'officer' END)`,
      // Whoever set ClaimsFlow up first also looks after the platform: other organisations are created from their account.
      `UPDATE users SET platform_admin = 1 WHERE id = (SELECT id FROM users WHERE role = 'manager' ORDER BY created_at LIMIT 1)`,
      `UPDATE claims SET status = CASE WHEN handed_over_at IS NOT NULL THEN 'handed_over' ELSE 'intake' END`,
      // Nothing is stored about the stage yet, so every file is worked out again on first start.
      `INSERT INTO settings (key, value) VALUES ('restage', '1') ON CONFLICT(key) DO UPDATE SET value = '1'`,
    );
    return statements;
  }],

  // 2. Full-text search over files.
  [2, async () => [
    `CREATE VIRTUAL TABLE claims_fts USING fts5(ref, claimant_name, policy_number, vehicle_reg, source, notes, content='claims', content_rowid='rowid', tokenize='unicode61')`,
    `CREATE TRIGGER claims_fts_insert AFTER INSERT ON claims BEGIN
       INSERT INTO claims_fts(rowid, ref, claimant_name, policy_number, vehicle_reg, source, notes) VALUES (new.rowid, new.ref, new.claimant_name, new.policy_number, new.vehicle_reg, new.source, new.notes);
     END`,
    `CREATE TRIGGER claims_fts_delete AFTER DELETE ON claims BEGIN
       INSERT INTO claims_fts(claims_fts, rowid, ref, claimant_name, policy_number, vehicle_reg, source, notes) VALUES ('delete', old.rowid, old.ref, old.claimant_name, old.policy_number, old.vehicle_reg, old.source, old.notes);
     END`,
    `CREATE TRIGGER claims_fts_update AFTER UPDATE OF ref, claimant_name, policy_number, vehicle_reg, source, notes ON claims BEGIN
       INSERT INTO claims_fts(claims_fts, rowid, ref, claimant_name, policy_number, vehicle_reg, source, notes) VALUES ('delete', old.rowid, old.ref, old.claimant_name, old.policy_number, old.vehicle_reg, old.source, old.notes);
       INSERT INTO claims_fts(rowid, ref, claimant_name, policy_number, vehicle_reg, source, notes) VALUES (new.rowid, new.ref, new.claimant_name, new.policy_number, new.vehicle_reg, new.source, new.notes);
     END`,
    `INSERT INTO claims_fts(claims_fts) VALUES ('rebuild')`,
  ]],

  // 3. Deadlines, notifications, notes and tasks, decisions with approval limits, security, custom fields, branding, the API and webhooks.
  [3, async () => {
    const add = (table: string, column: string, type: string) => `ALTER TABLE ${table} ADD COLUMN ${column} ${type}`;
    const grant = (permission: string, keys: string[]) =>
      `UPDATE roles SET permissions_json = json_insert(permissions_json, '$[#]', '${permission}') WHERE key IN (${keys.map((key) => `'${key}'`).join(',')}) AND permissions_json NOT LIKE '%"${permission}"%'`;
    return [
      add('claims', 'due_at', 'TEXT'),
      add('claims', 'warned_at', 'TEXT'),
      add('claims', 'escalated_at', 'TEXT'),
      add('claims', 'custom_json', "TEXT NOT NULL DEFAULT '{}'"),
      'CREATE INDEX claims_due ON claims(org_id, status, due_at)',
      add('roles', 'approval_limit', 'REAL'),
      add('users', 'totp_secret', "TEXT NOT NULL DEFAULT ''"),
      add('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0'),
      add('users', 'recovery_json', "TEXT NOT NULL DEFAULT '[]'"),
      add('users', 'notify_email', 'INTEGER NOT NULL DEFAULT 1'),
      add('sessions', 'id', 'TEXT'),
      add('sessions', 'created_at', 'TEXT'),
      add('sessions', 'last_seen_at', 'TEXT'),
      add('sessions', 'user_agent', "TEXT NOT NULL DEFAULT ''"),
      add('sessions', 'ip', "TEXT NOT NULL DEFAULT ''"),
      add('sessions', 'method', "TEXT NOT NULL DEFAULT 'password'"),
      "UPDATE sessions SET id = lower(hex(randomblob(8))) WHERE id IS NULL",
      'CREATE INDEX sessions_user ON sessions(user_id)',
      add('invitations', 'kind', "TEXT NOT NULL DEFAULT 'invite'"),
      add('organisations', 'logo', "TEXT NOT NULL DEFAULT ''"),
      add('organisations', 'brand_color', "TEXT NOT NULL DEFAULT ''"),
      `CREATE TABLE login_tickets (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, method TEXT NOT NULL, expires_at TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE notifications (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL,
        title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', claim_id TEXT, link TEXT NOT NULL DEFAULT '', read_at TEXT, created_at TEXT NOT NULL
      )`,
      'CREATE INDEX notifications_user ON notifications(user_id, read_at, created_at)',
      `CREATE TABLE notes (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE, author_id TEXT, author TEXT NOT NULL,
        body TEXT NOT NULL, mentions_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL
      )`,
      'CREATE INDEX notes_claim ON notes(claim_id, created_at)',
      `CREATE TABLE tasks (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE, title TEXT NOT NULL,
        assignee_id TEXT, due_at TEXT, done_at TEXT, done_by TEXT, created_by_id TEXT, created_by TEXT NOT NULL, reminded_at TEXT, created_at TEXT NOT NULL
      )`,
      'CREATE INDEX tasks_assignee ON tasks(org_id, assignee_id, done_at)',
      'CREATE INDEX tasks_claim ON tasks(claim_id)',
      `CREATE TABLE decisions (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE, outcome TEXT NOT NULL,
        amount REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, requested_by_id TEXT, requested_by TEXT NOT NULL,
        decided_by_id TEXT, decided_by TEXT, decided_note TEXT NOT NULL DEFAULT '', decided_at TEXT, created_at TEXT NOT NULL
      )`,
      'CREATE INDEX decisions_org ON decisions(org_id, status, created_at)',
      'CREATE INDEX decisions_claim ON decisions(claim_id)',
      `CREATE TABLE api_keys (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT UNIQUE NOT NULL,
        scopes_json TEXT NOT NULL DEFAULT '[]', created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
      )`,
      `CREATE TABLE webhooks (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, events_json TEXT NOT NULL DEFAULT '[]',
        active INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_status TEXT NOT NULL DEFAULT '', last_at TEXT
      )`,
      `CREATE TABLE webhook_deliveries (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, event TEXT NOT NULL,
        payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL,
        response TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      )`,
      'CREATE INDEX deliveries_due ON webhook_deliveries(status, next_at)',
      // Starting limits: an officer decides small amounts alone, a team leader more, a manager anything.
      "UPDATE roles SET approval_limit = CASE key WHEN 'officer' THEN 10000 WHEN 'team_leader' THEN 100000 ELSE NULL END WHERE key IN ('officer','team_leader')",
      grant('notes.write', ['manager', 'team_leader', 'officer', 'intake']),
      grant('decisions.make', ['manager', 'team_leader', 'officer']),
      grant('decisions.approve', ['manager', 'team_leader']),
      grant('integrations.manage', ['manager']),
    ];
  }],
  // 4. The commercial desk: offers and negotiation rounds, bills, client volume terms, walls and conflict checks.
  [4, async () => {
    const grant = (permission: string, keys: string[]) =>
      `UPDATE roles SET permissions_json = json_insert(permissions_json, '$[#]', '${permission}') WHERE key IN (${keys.map((key) => `'${key}'`).join(',')}) AND permissions_json NOT LIKE '%"${permission}"%'`;
    return [
      `CREATE TABLE offers (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE, round INTEGER NOT NULL,
        status TEXT NOT NULL, body_json TEXT NOT NULL, worked_json TEXT NOT NULL, total REAL NOT NULL DEFAULT 0, cost REAL, margin REAL,
        guard_ok INTEGER NOT NULL DEFAULT 1, guard_reason TEXT NOT NULL DEFAULT '',
        made_by_id TEXT, made_by TEXT NOT NULL, approved_by TEXT, approved_note TEXT NOT NULL DEFAULT '', approved_at TEXT,
        sent_at TEXT, valid_until TEXT, response TEXT, client_amount REAL, client_note TEXT NOT NULL DEFAULT '', client_name TEXT NOT NULL DEFAULT '',
        responded_via TEXT, responded_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      'CREATE INDEX offers_claim ON offers(claim_id, round)',
      'CREATE INDEX offers_org ON offers(org_id, status, responded_at)',
      `CREATE TABLE bills (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
        amount REAL NOT NULL, written_off REAL NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', billed_at TEXT NOT NULL, created_by TEXT NOT NULL
      )`,
      'CREATE INDEX bills_claim ON bills(claim_id)',
      'CREATE INDEX bills_org ON bills(org_id, billed_at)',
      `CREATE TABLE client_terms (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, client_key TEXT NOT NULL, name TEXT NOT NULL, tiers_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE (org_id, client_key)
      )`,
      `CREATE TABLE walls (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, name TEXT NOT NULL, client_key TEXT NOT NULL, client_name TEXT NOT NULL,
        members_json TEXT NOT NULL DEFAULT '[]', reason TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (org_id, client_key)
      )`,
      `CREATE TABLE conflict_checks (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT REFERENCES claims(id) ON DELETE CASCADE, names_json TEXT NOT NULL,
        hits_json TEXT NOT NULL, outcome TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', checked_by TEXT NOT NULL, checked_at TEXT NOT NULL
      )`,
      'CREATE INDEX conflict_claim ON conflict_checks(claim_id, checked_at)',
      grant('offers.make', ['manager', 'team_leader', 'officer']),
      grant('offers.approve', ['manager', 'team_leader']),
      grant('pricing.manage', ['manager']),
      grant('walls.manage', ['manager']),
      grant('conflicts.check', ['manager', 'team_leader', 'officer', 'intake']),
    ];
  }],
  // 5. The platform: plans, usage, invoices, errors and support access; and outside vendors with their own portal.
  [5, async () => {
    const add = (table: string, column: string, type: string) => `ALTER TABLE ${table} ADD COLUMN ${column} ${type}`;
    const grant = (permission: string, keys: string[]) =>
      `UPDATE roles SET permissions_json = json_insert(permissions_json, '$[#]', '${permission}') WHERE key IN (${keys.map((key) => `'${key}'`).join(',')}) AND permissions_json NOT LIKE '%"${permission}"%'`;
    const plan = (id: string, name: string, price: number, sort: number, limits: object, overage: object, trial: number) =>
      ({ sql: 'INSERT INTO plans (id, name, price, limits_json, overage_json, trial_days, sort, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)', args: [id, name, price, JSON.stringify(limits), JSON.stringify(overage), trial, sort, stamp()] });
    return [
      `CREATE TABLE plans (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, limits_json TEXT NOT NULL DEFAULT '{}', overage_json TEXT NOT NULL DEFAULT '{}',
        trial_days INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, internal INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      )`,
      plan('plan_starter', 'Starter', 149, 1, { users: 5, files: 150, documents: 1500, storageGb: 10 }, { file: 1.5, document: 0.12 }, 14),
      plan('plan_team', 'Team', 449, 2, { users: 25, files: 750, documents: 7500, storageGb: 50 }, { file: 1.2, document: 0.1 }, 14),
      plan('plan_business', 'Business', 1290, 3, { users: 100, files: 3000, documents: 30000, storageGb: 250 }, { file: 0.9, document: 0.08 }, 30),
      plan('plan_enterprise', 'Enterprise', 3500, 4, {}, {}, 30),
      { sql: "INSERT INTO plans (id, name, price, limits_json, overage_json, trial_days, sort, active, internal, created_at) VALUES ('plan_internal', 'Internal', 0, '{}', '{}', 0, 9, 1, 1, ?)", args: [stamp()] },
      add('organisations', 'plan_id', 'TEXT'),
      add('organisations', 'trial_ends_at', 'TEXT'),
      add('organisations', 'billing_email', "TEXT NOT NULL DEFAULT ''"),
      add('organisations', 'billing_note', "TEXT NOT NULL DEFAULT ''"),
      "UPDATE organisations SET plan_id = CASE WHEN id = 'org_default' THEN 'plan_internal' ELSE 'plan_team' END WHERE plan_id IS NULL",
      `CREATE TABLE usage (org_id TEXT NOT NULL, month TEXT NOT NULL, metric TEXT NOT NULL, n REAL NOT NULL DEFAULT 0, PRIMARY KEY (org_id, month, metric))`,
      `CREATE TABLE invoices (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, number TEXT NOT NULL UNIQUE, period TEXT NOT NULL, lines_json TEXT NOT NULL, total REAL NOT NULL, currency TEXT NOT NULL,
        status TEXT NOT NULL, issued_at TEXT NOT NULL, due_at TEXT NOT NULL, paid_at TEXT, note TEXT NOT NULL DEFAULT '', UNIQUE (org_id, period)
      )`,
      'CREATE INDEX invoices_status ON invoices(status, due_at)',
      `CREATE TABLE platform_errors (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id TEXT, at TEXT NOT NULL, route TEXT NOT NULL, message TEXT NOT NULL)`,
      'CREATE INDEX platform_errors_at ON platform_errors(at)',
      `CREATE TABLE support_grants (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, level TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', granted_by TEXT NOT NULL, granted_by_id TEXT,
        expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL
      )`,
      'CREATE INDEX support_grants_org ON support_grants(org_id, expires_at)',
      add('sessions', 'support_org', 'TEXT'),
      add('sessions', 'support_grant', 'TEXT'),
      `CREATE TABLE vendor_accounts (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', password_hash TEXT,
        invite_hash TEXT, invite_expires TEXT, created_at TEXT NOT NULL, last_login_at TEXT
      )`,
      'CREATE TABLE vendor_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES vendor_accounts(id) ON DELETE CASCADE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL)',
      `CREATE TABLE vendors (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, account_id TEXT REFERENCES vendor_accounts(id), name TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', email TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '', services_json TEXT NOT NULL DEFAULT '[]', regions TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
        note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (org_id, email)
      )`,
      `CREATE TABLE jobs (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL, claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE, vendor_id TEXT NOT NULL REFERENCES vendors(id),
        service TEXT NOT NULL, instructions TEXT NOT NULL DEFAULT '', due_at TEXT, status TEXT NOT NULL, shared_docs_json TEXT NOT NULL DEFAULT '[]',
        vendor_note TEXT NOT NULL DEFAULT '', quote_amount REAL, invoice_amount REAL, invoice_note TEXT NOT NULL DEFAULT '', invoice_status TEXT NOT NULL DEFAULT 'none',
        invoice_reason TEXT NOT NULL DEFAULT '', rating INTEGER, rating_note TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL, created_by_id TEXT,
        accepted_at TEXT, submitted_at TEXT, completed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      'CREATE INDEX jobs_claim ON jobs(claim_id)',
      'CREATE INDEX jobs_vendor ON jobs(vendor_id, status)',
      add('documents', 'job_id', 'TEXT'),
      grant('vendors.manage', ['manager']),
      grant('jobs.assign', ['manager', 'team_leader', 'officer']),
    ];
  }],
];

export async function migrate(client: Client) {
  await client.execute('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, at TEXT NOT NULL)');
  const applied = new Set((await client.execute('SELECT version FROM schema_migrations')).rows.map((row) => Number(row.version)));
  for (const [version, build] of MIGRATIONS) {
    if (applied.has(version)) continue;
    const statements = await build(client);
    try {
      await client.batch([{ sql: 'INSERT INTO schema_migrations (version, at) VALUES (?, ?)', args: [version, stamp()] }, ...statements], 'write');
    } catch (error) {
      // Another copy applied it a moment ago.
      const done = (await client.execute({ sql: 'SELECT 1 FROM schema_migrations WHERE version = ?', args: [version] })).rows.length;
      if (!done) throw error;
    }
  }
}
