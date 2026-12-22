import ExcelJS from 'exceljs';
import { fieldHidden, HIDDEN, maskRow, scopeWhere, type Access } from './access.ts';
import { claimRows, currentIndustry, stageLabels, type ClaimRow } from './claims.ts';
import { all, count, orgId } from './db.ts';
import { documentTypes } from './doctypes.ts';
import type { Industry } from './industries.ts';
import { customFields } from './fields.ts';

type Column = [string, (row: ClaimRow) => string | number];
const columnsFor = ({ words, fields }: Industry): Column[] => {
  const optional = (field: { label: string } | null, read: Column[1]): Column[] => (field ? [[field.label, read]] : []);
  return [
    ['Reference', (r) => r.ref], [words.kind, (r) => r.className ?? ''], ['Stage', (r) => r.stageLabel],
    [fields.person.label, (r) => r.claimantName], ...optional(fields.reference, (r) => r.policyNumber), ...optional(fields.subject, (r) => r.vehicleReg),
    ...optional(fields.event, (r) => r.lossDate), [words.source, (r) => r.source], ['Documents', (r) => r.documents],
    ['Missing', (r) => r.missing.join('; ')], ['Open flags', (r) => r.openFlags], ['Status', (r) => r.statusLabel],
    [`Allocated to`, (r) => r.assignedTo?.name ?? ''], ['Complexity', (r) => r.complexity], ['Opened', (r) => r.createdAt.slice(0, 10)],
    ['Due', (r) => r.dueAt?.slice(0, 16).replace('T', ' ') ?? ''], ['Overdue', (r) => (r.deadline === 'overdue' ? 'Yes' : '')],
  ];
};

/** Exports hold only the files this person may see, without the details hidden from them. No access means the whole organisation, for scripts and tests. */
const visible = (access?: Access) => (access ? scopeWhere(access) : { sql: 'c.org_id = c.org_id', args: [] as unknown[] });

async function claimsTable(access?: Access) {
  const industry = await currentIndustry();
  const columns: Column[] = [...columnsFor(industry), ...(await customFields()).filter((field) => field.onDesk).map((field): Column => [field.label, (r) => r.custom?.[field.key] ?? ''])];
  const where = visible(access);
  const orgFilter = access ? '' : ' AND c.org_id = ?';
  const rows = await claimRows(await all(`SELECT c.* FROM claims c WHERE ${where.sql} AND c.industry = ?${orgFilter} ORDER BY c.seq`, ...where.args, industry.id, ...(access ? [] : [orgId()])));
  return { head: columns.map(([name]) => name), rows: rows.map((row) => columns.map(([, read]) => read(access ? maskRow(access, row) : row))) };
}

async function fieldsTable(access?: Access) {
  const where = visible(access);
  const rows = (await all(
    `SELECT c.ref, d.filename, d.doc_type, d.fields_json FROM documents d JOIN claims c ON c.id = d.claim_id WHERE d.status = 'done' AND ${where.sql} AND c.industry = ?${access ? '' : ' AND c.org_id = ?'} ORDER BY c.seq, d.created_at`,
    ...where.args, (await currentIndustry()).id, ...(access ? [] : [orgId()]),
  )).flatMap((doc) =>
    JSON.parse(doc.fields_json).map((field: Record<string, unknown>) => [
      doc.ref, doc.filename, documentTypes[doc.doc_type] ?? doc.doc_type, field.label, access && fieldHidden(access, String(field.key)) ? HIDDEN : field.value, field.page, field.confidence,
    ]),
  );
  return { head: ['Reference', 'File', 'Document', 'Detail', 'Value', 'Page', 'Confidence'], rows };
}

/** A spreadsheet treats a cell starting with these as a formula, and these values come from outside documents. */
const safeCell = (value: unknown) => {
  const text = String(value ?? '');
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
};

export async function claimsCsv(access?: Access): Promise<string> {
  const { head, rows } = await claimsTable(access);
  return [head, ...rows].map((row) => row.map((cell) => `"${safeCell(cell).replaceAll('"', '""')}"`).join(',')).join('\r\n');
}

export async function workbook(access?: Access): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  for (const [name, table] of [[(await currentIndustry()).words.files.replace(/^./, (letter) => letter.toUpperCase()), await claimsTable(access)], ['Extracted details', await fieldsTable(access)]] as const) {
    const sheet = book.addWorksheet(name);
    sheet.addRow(table.head).font = { bold: true };
    table.rows.forEach((row: unknown[]) => sheet.addRow(row.map((cell) => (typeof cell === 'number' ? cell : safeCell(cell)))));
    sheet.columns.forEach((column) => (column.width = 22));
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** Counts come from SQL over stored columns, so the dashboard stays quick however many files there are. */
export async function dashboard(access: Access) {
  const industry = await currentIndustry();
  const where = scopeWhere(access);
  const base = `FROM claims c WHERE ${where.sql} AND c.industry = ?`;
  const args = [...where.args, industry.id];
  const [byStage, byStatus, sources, waitingRows, docs, totals, people] = await Promise.all([
    all(`SELECT c.stage, COUNT(*) AS n ${base} AND c.status <> 'handed_over' GROUP BY c.stage`, ...args),
    all(`SELECT c.status, COUNT(*) AS n ${base} GROUP BY c.status`, ...args),
    all(`SELECT COALESCE(NULLIF(c.source, ''), 'Not recorded') AS source, COUNT(*) AS total, SUM(CASE WHEN c.missing_json <> '[]' THEN 1 ELSE 0 END) AS incomplete ${base} GROUP BY 1 ORDER BY 3 DESC, 2 DESC LIMIT 25`, ...args),
    all(`SELECT c.* ${base} AND c.stage = 'missing' AND c.status <> 'handed_over' ORDER BY c.created_at LIMIT 50`, ...args),
    all(`SELECT d.status, COUNT(*) AS n FROM documents d JOIN claims c ON c.id = d.claim_id WHERE ${where.sql} AND c.industry = ? GROUP BY d.status`, ...args),
    all(`SELECT SUM(CASE WHEN c.status <> 'handed_over' THEN c.open_flags ELSE 0 END) AS flags ${base}`, ...args),
    count("SELECT COUNT(*) AS n FROM inbound WHERE org_id = ? AND status = 'waiting'", access.orgId),
  ]);
  const daysSince = (iso: string) => Math.floor((Date.now() - new Date(iso).getTime()) / 864e5);
  const statusCount = (status: string) => Number(byStatus.find((row) => row.status === status)?.n ?? 0);
  const stages: Record<string, number> = {};
  for (const row of byStage) stages[stageLabels[row.stage] ?? row.stage] = Number(row.n);
  const waiting = (await claimRows(waitingRows)).map((claim) => ({ id: claim.id, ref: claim.ref, claimantName: claim.claimantName, source: claim.source, missing: claim.missing, days: daysSince(claim.createdAt) }));
  const open = byStatus.filter((row) => row.status !== 'handed_over').reduce((sum, row) => sum + Number(row.n), 0);
  return {
    openClaims: open,
    handedOver: statusCount('handed_over'),
    documentsRead: Number(docs.find((row) => row.status === 'done')?.n ?? 0),
    openFlags: Number(totals[0]?.flags ?? 0),
    stages,
    statuses: Object.fromEntries(byStatus.map((row) => [row.status, Number(row.n)])),
    waitingToSort: people,
    waiting,
    sources: sources.map((row) => ({ source: row.source as string, total: Number(row.total), incomplete: Number(row.incomplete) }))
      .sort((a, b) => b.incomplete / b.total - a.incomplete / a.total || b.total - a.total),
  };
}
