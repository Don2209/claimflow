import { actingUserId, all, audit, batch, claimSetting, get, now, orgId, run, type Row } from './db.ts';
import { checklistSeed } from './migrations.ts';
import { documentTypes } from './doctypes.ts';
import { config } from './config.ts';
import { industries, industryOf, industryView, type Industry } from './industries.ts';
import { addUp, buildInsights, parseMoney } from './insights.ts';
import { customFields } from './fields.ts';
import { deadlineState } from './sla.ts';

type DocBrief = { id: string; claim_id: string; status: string; doc_type: string | null };
type ItemBrief = { class_id: string; doc_type: string; required: number };
type FlagBrief = { claim_id: string; severity: string };

/** What a claim's checklist, stage and counts are worked out from, for many claims in four queries. */
export async function factsFor(claimIds: string[] | null, org = orgId()) {
  const where = claimIds ? `WHERE claim_id IN (${claimIds.map(() => '?').join(',') || "''"})` : '';
  const ids = claimIds ?? [];
  const [items, docs, flags, classes] = await Promise.all([
    all('SELECT i.class_id, i.doc_type, i.required FROM checklist_items i JOIN classes k ON k.id = i.class_id WHERE k.org_id = ? ORDER BY i.position', org),
    all(`SELECT id, claim_id, status, doc_type FROM documents ${where}`, ...ids),
    all(`SELECT claim_id, severity FROM flags ${where ? `${where} AND` : 'WHERE'} status = 'open'`, ...ids),
    all('SELECT id, name FROM classes WHERE org_id = ?', org),
  ]);
  const group = <T extends Row>(rows: Row[], key: string) => {
    const out = new Map<string, T[]>();
    for (const row of rows) out.set(row[key], [...(out.get(row[key]) ?? []), row as T]);
    return out;
  };
  return {
    items: group<ItemBrief>(items, 'class_id'),
    docs: group<DocBrief>(docs, 'claim_id'),
    flags: group<FlagBrief>(flags, 'claim_id'),
    classNames: new Map(classes.map((row) => [row.id as string, row.name as string])),
  };
}
export type Facts = Awaited<ReturnType<typeof factsFor>>;

export function checklistFrom(claim: Row, facts: Facts) {
  const items = claim.class_id ? facts.items.get(claim.class_id) ?? [] : [];
  const done = (facts.docs.get(claim.id) ?? []).filter((doc) => doc.status === 'done');
  return items.map((item) => ({
    type: item.doc_type,
    label: documentTypes[item.doc_type] ?? item.doc_type,
    required: Boolean(item.required),
    documentIds: done.filter((doc) => doc.doc_type === item.doc_type).map((doc) => doc.id),
  }));
}

/** Where the file stands, worked out from its contents so it can never be out of date. */
export function stageFrom(claim: Row, facts: Facts): string {
  if (claim.handed_over_at) return 'handed_over';
  const docs = facts.docs.get(claim.id) ?? [];
  if (docs.some((doc) => doc.status === 'queued' || doc.status === 'reading') || claim.analysis_status === 'running') return 'reading';
  if (!docs.length) return 'new';
  if (docs.some((doc) => doc.status === 'failed')) return 'needs_person';
  if (checklistFrom(claim, facts).some((item) => item.required && !item.documentIds.length)) return 'missing';
  return (facts.flags.get(claim.id) ?? []).some((flag) => flag.severity === 'attention') ? 'flagged' : 'ready';
}

export async function checklistFor(claim: Row) {
  return checklistFrom(claim, await factsFor([claim.id], claim.org_id));
}

export async function stageOf(claim: Row): Promise<string> {
  return stageFrom(claim, await factsFor([claim.id], claim.org_id));
}

export const stageLabels: Record<string, string> = {
  new: 'No documents yet',
  reading: 'Being read',
  needs_person: 'Needs a person',
  missing: 'Waiting on documents',
  flagged: 'Flagged',
  ready: 'Ready for review',
  handed_over: 'Handed over',
};

/** Where a file is in its life, from arriving to being handed over. Stored, so queues and lists filter in SQL. */
export const statusLabels: Record<string, string> = {
  intake: 'Being sorted',
  validating: 'Waiting on documents',
  ready: 'Ready for allocation',
  allocated: 'Allocated',
  in_progress: 'In progress',
  handed_over: 'Handed over',
};

/** The organisation's industry: the one new files belong to, and whose files the desk shows. */
export const currentIndustry = async (): Promise<Industry> => industryOf(await get('SELECT industry FROM organisations WHERE id = ?', orgId()));

export const currentOrganisation = async () => (await get('SELECT * FROM organisations WHERE id = ?', orgId()))!;

/** Moves the desk to another industry. Files and checklists from the last one are kept, and come back with it. */
export async function chooseIndustry(id: string): Promise<Industry> {
  const industry = industries[id];
  // Its checklists go in the first time only, so a manager's later changes stay.
  if (await claimSetting(`seeded:${id}`)) {
    await batch(checklistSeed(orgId(), id).map((statement) => (typeof statement === 'string' ? [statement] : [statement.sql, ...(statement.args as unknown[])]) as [string, ...unknown[]]));
  }
  await run('UPDATE organisations SET industry = ? WHERE id = ?', id, orgId());
  return industry;
}

export async function createClaim(input: Partial<Record<string, string | null>>, actor: string): Promise<Row> {
  const id = crypto.randomUUID();
  const stamp = now();
  const org = await currentOrganisation();
  const industry = industryOf(org);
  // The number is taken inside the insert, so two files opened at the same moment never get the same reference.
  // Each organisation has its own code, so references are unique across the whole platform.
  await run(
    `INSERT INTO claims (id, org_id, seq, ref, industry, class_id, claimant_name, contact_email, contact_phone, policy_number, vehicle_reg, policy_start, policy_end, loss_date, source, notes, portal_token, created_by, created_by_id, created_at, updated_at)
     SELECT ?, ?, next.n, ? || printf('%05d', next.n), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM (SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM claims WHERE org_id = ?) AS next`,
    id, org.id, `${org.code}-${new Date().getFullYear()}-`, industry.id, input.class_id || null, input.claimant_name || '', input.contact_email || '', input.contact_phone || '', input.policy_number || '',
    input.vehicle_reg || '', input.policy_start || '', input.policy_end || '', input.loss_date || '', input.source || '', input.notes || '',
    crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', ''), actor, actingUserId(), stamp, stamp, org.id,
  );
  const claim = (await get('SELECT * FROM claims WHERE id = ?', id))!;
  await audit(actor, `Opened ${industry.words.file}`, claim.ref);
  const { emit, fileEvent } = await import('./webhooks.ts');
  await emit('file.created', fileEvent(claim));
  return claim;
}

const normal = (value: unknown) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const digitsAndLetters = normal;
// Compared as numbers, because "1,200 kg" and "1200.00 KG" are the same weight.
const COUNTED = new Set(['gross_weight', 'package_count']);
const comparableValue = (key: string, value: string) => (COUNTED.has(key) ? String(parseMoney(value)?.value ?? '') : normal(value));

type NewFlag = { key: string; severity: string; title: string; detail: string; documentIds: string[] };

async function fieldsByKey(claimId: string) {
  const out = new Map<string, { value: string; documentId: string; label: string }[]>();
  for (const doc of await all("SELECT id, fields_json FROM documents WHERE claim_id = ? AND status = 'done'", claimId)) {
    for (const field of JSON.parse(doc.fields_json)) {
      if (!field.value) continue;
      const list = out.get(field.key) ?? [];
      list.push({ value: field.value, documentId: doc.id, label: field.label });
      out.set(field.key, list);
    }
  }
  return out;
}

/** Checks that need no AI, so they hold even when the AI is unavailable. */
export async function ruleFlags(claim: Row): Promise<NewFlag[]> {
  const flags: NewFlag[] = [];
  const fields = await fieldsByKey(claim.id);
  const industry = industryOf(claim);
  const { words } = industry;
  const entered: Record<string, string> = {
    [industry.fields.reference?.key ?? '']: claim.policy_number,
    [industry.fields.subject?.key ?? '']: claim.vehicle_reg,
  };

  for (const { key, label } of industry.compare) {
    const onClaim = entered[key] ?? '';
    const found = fields.get(key) ?? [];
    const values = new Map(found.map((field) => [comparableValue(key, field.value), field.value]));
    if (onClaim) values.set(comparableValue(key, onClaim), onClaim);
    values.delete('');
    if (values.size > 1) {
      flags.push({
        key: `rule:differs:${key}:${[...values.keys()].sort().join('|')}`,
        severity: 'attention',
        title: `${label} differs across this file`,
        detail: `Found: ${[...values.values()].join(', ')}.`,
        documentIds: [...new Set(found.map((field) => field.documentId))],
      });
    }
  }

  const loss = claim.loss_date || fields.get('loss_date')?.[0]?.value || '';
  const start = claim.policy_start || fields.get('policy_start')?.[0]?.value || '';
  const end = claim.policy_end || fields.get('policy_end')?.[0]?.value || '';
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (industry.cover && iso.test(loss) && ((iso.test(start) && loss < start) || (iso.test(end) && loss > end))) {
    flags.push({
      key: `rule:period:${loss}:${start}:${end}`,
      severity: 'attention',
      title: 'Loss date is outside the policy period',
      detail: `Loss date ${loss}. Policy period ${start || 'unknown'} to ${end || 'unknown'}.`,
      documentIds: [],
    });
  }

  for (const doc of await all('SELECT id, filename, sha256 FROM documents WHERE claim_id = ?', claim.id)) {
    const other = await get(
      `SELECT c.ref FROM documents d JOIN claims c ON c.id = d.claim_id WHERE d.sha256 = ? AND d.claim_id <> ? AND c.org_id = ? LIMIT 1`,
      doc.sha256, claim.id, claim.org_id,
    );
    if (other) {
      flags.push({
        key: `rule:same-file:${doc.sha256}:${other.ref}`,
        severity: 'attention',
        title: `The same file is on ${words.file} ${other.ref}`,
        detail: `${doc.filename} is an identical copy of a document on ${other.ref}.`,
        documentIds: [doc.id],
      });
    }
  }

  for (const doc of await all("SELECT id, filename, fields_json, line_items_json FROM documents WHERE claim_id = ? AND status = 'done' AND doc_type IN ('repair_quote','invoice','receipt','commercial_invoice')", claim.id)) {
    const total = JSON.parse(doc.fields_json).find((field: Row) => field.key === 'amount_total' && field.value)?.value ?? '';
    const check = addUp(JSON.parse(doc.line_items_json), total);
    if (check && !check.matches) {
      flags.push({
        key: `rule:adds-up:${doc.id}:${check.sum.value}:${check.total.value}`,
        severity: 'attention',
        title: `The figures on ${doc.filename} do not add up`,
        detail: `Its items add up to ${check.sum.currency} ${check.sum.value.toFixed(2)}, but its total says ${check.total.currency} ${check.total.value.toFixed(2)}.`,
        documentIds: [doc.id],
      });
    }
  }

  const today = now().slice(0, 10);
  for (const doc of await all("SELECT id, filename, doc_type, fields_json FROM documents WHERE claim_id = ? AND status = 'done'", claim.id)) {
    const dateOf = (key: string) => {
      const value = JSON.parse(doc.fields_json).find((field: Row) => field.key === key)?.value ?? '';
      return iso.test(value) ? (value as string) : '';
    };
    const label = documentTypes[doc.doc_type] ?? doc.filename;
    const expires = industry.checkExpiry ? dateOf('expiry_date') : '';
    if (expires && expires < today) {
      flags.push({ key: `rule:expired:${doc.id}:${expires}`, severity: 'attention', title: `${label} has expired`, detail: `${doc.filename} expired on ${expires}.`, documentIds: [doc.id] });
    }
    const freshFor = industry.freshFor[doc.doc_type];
    const dated = freshFor ? dateOf('document_date') || dateOf('statement_end') : '';
    const age = dated ? Math.floor((Date.parse(today) - Date.parse(dated)) / 864e5) : 0;
    if (freshFor && age > freshFor) {
      flags.push({ key: `rule:old:${doc.id}:${dated}`, severity: 'note', title: `${label} is ${age} days old`, detail: `${doc.filename} is dated ${dated}. Ask for a newer one if your rules need it.`, documentIds: [doc.id] });
    }
  }

  const references = [...(fields.get('quote_number') ?? []), ...(fields.get('invoice_number') ?? [])];
  const elsewhere = references.length
    ? await all(`SELECT DISTINCT c.ref, d.fields_json FROM documents d JOIN claims c ON c.id = d.claim_id WHERE d.claim_id <> ? AND c.org_id = ? AND d.status = 'done'`, claim.id, claim.org_id)
    : [];
  for (const key of ['quote_number', 'invoice_number']) {
    for (const field of fields.get(key) ?? []) {
      const value = digitsAndLetters(field.value);
      if (!value) continue;
      const matches = elsewhere.filter((row) => JSON.parse(row.fields_json).some((other: Row) => other.key === key && digitsAndLetters(other.value) === value));
      for (const ref of new Set(matches.map((row) => row.ref as string))) {
        flags.push({
          key: `rule:repeat:${key}:${value}:${ref}`,
          severity: 'attention',
          title: `${field.label} ${field.value} also appears on ${words.file} ${ref}`,
          detail: `The same reference is on another ${words.file}. Check whether it is the same quote or invoice.`,
          documentIds: [field.documentId],
        });
      }
    }
  }

  // The same reference and the same event on another open file: probably one matter opened twice.
  const reference = normal(claim.policy_number);
  if (reference.length >= 4) {
    const twin = await get(
      `SELECT ref FROM claims WHERE org_id = ? AND id <> ? AND reference_norm = ? AND handed_over_at IS NULL AND (loss_date = ? OR loss_date = '' OR ? = '') ORDER BY created_at LIMIT 1`,
      claim.org_id, claim.id, reference, claim.loss_date, claim.loss_date,
    );
    if (twin) {
      flags.push({
        key: `rule:duplicate:${twin.ref}`,
        severity: 'attention',
        title: `This may be the same ${words.file} as ${twin.ref}`,
        detail: `${industry.fields.reference?.label ?? 'The reference'} ${claim.policy_number} is also on open ${words.file} ${twin.ref}${claim.loss_date ? ` with the same date` : ''}. Merge them if they are one.`,
        documentIds: [],
      });
    }
  }
  return flags;
}

export async function saveFlags(claimId: string, origin: string, flags: NewFlag[]) {
  // A dismissed flag stays dismissed, and a flag whose cause has gone away is removed.
  const keys = flags.map((flag) => flag.key);
  const statements: [string, ...unknown[]][] = [];
  for (const old of await all("SELECT id, key FROM flags WHERE claim_id = ? AND origin = ? AND status = 'open'", claimId, origin)) {
    if (!keys.includes(old.key)) statements.push(['DELETE FROM flags WHERE id = ?', old.id]);
  }
  for (const flag of flags) {
    statements.push([
      `INSERT INTO flags (id, claim_id, key, origin, severity, title, detail, document_ids, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(claim_id, key) DO UPDATE SET title = excluded.title, detail = excluded.detail, document_ids = excluded.document_ids`,
      crypto.randomUUID(), claimId, flag.key, origin, flag.severity, flag.title, flag.detail, JSON.stringify(flag.documentIds), now(),
    ]);
  }
  if (statements.length) await batch(statements);
}

export const portalLink = (claim: Row) => `${config.publicUrl}/upload/${claim.portal_token}`;

export async function claimDetail(claim: Row) {
  const industry = industryOf(claim);
  const [docRows, flagRows, facts, assignee, requests, inbound, fieldDefs] = await Promise.all([
    all('SELECT * FROM documents WHERE claim_id = ? ORDER BY created_at', claim.id),
    all('SELECT * FROM flags WHERE claim_id = ? ORDER BY status, severity, created_at', claim.id),
    factsFor([claim.id], claim.org_id),
    claim.assigned_to ? get('SELECT id, name FROM users WHERE id = ?', claim.assigned_to) : Promise.resolve(undefined),
    all('SELECT * FROM document_requests WHERE claim_id = ? ORDER BY created_at DESC', claim.id),
    all('SELECT id, channel, sender, subject, snippet, classification, confidence, status, created_at FROM inbound WHERE claim_id = ? ORDER BY created_at DESC LIMIT 50', claim.id),
    customFields(),
  ]);
  const stage = stageFrom(claim, facts);
  const documents = docRows.map((doc) => ({
    id: doc.id, filename: doc.filename, mime: doc.mime, size: doc.size, origin: doc.origin, status: doc.status, error: doc.error,
    docType: doc.doc_type, typeLabel: doc.doc_type ? documentTypes[doc.doc_type] ?? doc.doc_type : null, typeSetBy: doc.type_set_by,
    confidence: doc.confidence, language: doc.language, handwritten: Boolean(doc.handwritten), description: doc.description,
    issues: JSON.parse(doc.issues_json), fields: JSON.parse(doc.fields_json), lineItems: JSON.parse(doc.line_items_json), createdAt: doc.created_at,
  }));
  const summary = claim.summary_json ? JSON.parse(claim.summary_json) : null;
  const flags = flagRows.map((flag) => ({
    id: flag.id, origin: flag.origin, severity: flag.severity, title: flag.title, detail: flag.detail,
    documentIds: JSON.parse(flag.document_ids), status: flag.status, note: flag.note, resolvedBy: flag.resolved_by,
  }));
  const className = claim.class_id ? facts.classNames.get(claim.class_id) ?? null : null;
  return {
    id: claim.id, ref: claim.ref, industry: industryView(industry), classId: claim.class_id, className, claimantName: claim.claimant_name, contactEmail: claim.contact_email, contactPhone: claim.contact_phone,
    policyNumber: claim.policy_number, vehicleReg: claim.vehicle_reg, policyStart: claim.policy_start, policyEnd: claim.policy_end,
    lossDate: claim.loss_date, source: claim.source, notes: claim.notes, stage, stageLabel: stageLabels[stage],
    portalLink: portalLink(claim), summary,
    insights: buildInsights(
      { vehicleReg: claim.vehicle_reg, lossDate: claim.loss_date, policyStart: claim.policy_start, policyEnd: claim.policy_end, createdAt: claim.created_at },
      documents.map((doc) => ({ ...doc, docType: doc.docType ?? null })),
      summary,
      industry,
    ),
    draft: { subject: claim.draft_subject, body: claim.draft_body, sentAt: claim.draft_sent_at },
    analysisStatus: claim.analysis_status, analysisError: claim.analysis_error, analysedAt: claim.analysed_at,
    handedOverAt: claim.handed_over_at, createdBy: claim.created_by, createdAt: claim.created_at, updatedAt: claim.updated_at,
    checklist: checklistFrom(claim, facts), documents, flags,
    status: claim.status as string, statusLabel: statusLabels[claim.status] ?? claim.status,
    assignedTo: assignee ? { id: assignee.id as string, name: assignee.name as string } : null,
    assignedAt: claim.assigned_at as string | null, assignmentReason: claim.assignment_reason as string, complexity: claim.complexity as string,
    teamId: claim.team_id as string | null, duplicateOf: claim.duplicate_of as string | null,
    dueAt: claim.due_at as string | null, deadline: deadlineState(claim), escalatedAt: claim.escalated_at as string | null,
    custom: JSON.parse(claim.custom_json || '{}') as Record<string, string>, customFields: fieldDefs,
    requests: requests.map(requestView),
    correspondence: inbound.map((row) => ({
      id: row.id as string, channel: row.channel as string, sender: row.sender as string, subject: row.subject as string, snippet: row.snippet as string,
      classification: row.classification as string, status: row.status as string, at: row.created_at as string,
    })),
  };
}

export const requestView = (row: Row) => ({
  id: row.id as string, claimId: row.claim_id as string, items: JSON.parse(row.items_json) as string[], to: row.recipient as string,
  subject: row.subject as string, body: row.body as string, status: row.status as string, edited: Boolean(row.edited),
  createdBy: row.created_by as string, approvedBy: row.approved_by as string | null, sentAt: row.sent_at as string | null, via: row.via as string,
  remindersSent: Number(row.reminders_sent), lastReminderAt: row.last_reminder_at as string | null, fulfilledAt: row.fulfilled_at as string | null,
  createdAt: row.created_at as string, updatedAt: row.updated_at as string,
});

function rowFrom(claim: Row, classNames: Map<string, string>, people: Map<string, string>) {
  const stage = claim.stage as string;
  return {
    id: claim.id as string, ref: claim.ref as string, claimantName: claim.claimant_name as string, policyNumber: claim.policy_number as string,
    vehicleReg: claim.vehicle_reg as string, source: claim.source as string, className: claim.class_id ? classNames.get(claim.class_id) ?? null : null,
    stage, stageLabel: stageLabels[stage] ?? stage, createdAt: claim.created_at as string, updatedAt: claim.updated_at as string, lossDate: claim.loss_date as string,
    documents: Number(claim.document_count ?? 0),
    missing: JSON.parse(claim.missing_json || '[]') as string[],
    openFlags: Number(claim.open_flags ?? 0),
    status: claim.status as string, statusLabel: statusLabels[claim.status] ?? claim.status,
    assignedTo: claim.assigned_to ? { id: claim.assigned_to as string, name: people.get(claim.assigned_to) ?? 'Someone' } : null,
    complexity: claim.complexity as string, contactEmail: claim.contact_email as string,
    dueAt: claim.due_at as string | null, deadline: deadlineState(claim),
  };
}
export type ClaimRow = ReturnType<typeof rowFrom> & { custom: Record<string, string>; customKinds?: Record<string, string> };

/**
 * The list view of many files. Everything a row shows is stored on the file itself (see lifecycle.ts), so a page of
 * rows costs one query for the files, plus two small ones for names.
 */
export async function claimRows(claims: Row[]): Promise<ClaimRow[]> {
  if (!claims.length) return [];
  const assignees = [...new Set(claims.map((claim) => claim.assigned_to).filter(Boolean))] as string[];
  const [classes, people] = await Promise.all([
    all('SELECT id, name FROM classes WHERE org_id = ?', claims[0].org_id),
    assignees.length ? all(`SELECT id, name FROM users WHERE id IN (${assignees.map(() => '?').join(',')})`, ...assignees) : Promise.resolve([]),
  ]);
  const classNames = new Map(classes.map((row) => [row.id as string, row.name as string]));
  const names = new Map(people.map((row) => [row.id as string, row.name as string]));
  // Only the fields shown on the desk travel with list rows, with their kind so hidden ones can be masked.
  const onDesk = (await customFields()).filter((field) => field.onDesk);
  const kinds = Object.fromEntries(onDesk.map((field) => [field.key, field.sensitive]));
  return claims.map((claim) => {
    const values = JSON.parse(claim.custom_json || '{}') as Record<string, string>;
    return { ...rowFrom(claim, classNames, names), custom: Object.fromEntries(onDesk.map((field) => [field.key, values[field.key] ?? ''])), customKinds: kinds };
  });
}
