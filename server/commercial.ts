import { all, get, orgId, setting, setSetting, type Row } from './db.ts';
import type { Industry } from './industries.ts';

/**
 * The commercial desk: what each industry offers its client, how the numbers are worked out, and the guardrails that
 * send an offer to a second person before it leaves. A law firm prices matters from a rate card with a margin floor
 * and negotiates the fee with its client; a lender offers a loan above a minimum rate; an insurer offers a settlement
 * within the maker's authority; and so on. The numbers are always worked out here, on the server, so what was
 * approved is exactly what the client sees.
 */

export type TermKind = 'money' | 'percent' | 'months' | 'number' | 'text';
export type Term = { key: string; label: string; kind: TermKind; hint?: string };
export type Line = { label: string; amount: number; kind: 'charge' | 'deduction' | 'info' };
export type Phase = { name: string; hours: Record<string, number> };
export type Calc = 'phases' | 'settlement' | 'loan' | 'lease' | 'landed' | 'salary';
export type Tool = 'conflicts' | 'walls' | 'tiers' | 'comparables' | 'bills';

export type Pack = {
  /** "Fee proposal", "Loan offer". */
  offer: string;
  /** The menu and page name. */
  desk: string;
  /** What the headline number is called. */
  total: string;
  calc: Calc;
  /** Figures the person fills in, besides lines or phases. */
  terms: Term[];
  /** Lines a new offer starts with, for the line-based calculators. */
  lines: Line[];
  /** One sentence on the guardrail, for the screens. */
  guard: string;
  client: { title: string; intro: string; accept: string; counter: string; decline: string };
  tools: Tool[];
  /** Phase templates by type of file, for the phase builder. */
  phases?: Record<string, Phase[]>;
  /** Clauses the proposal offers to include, exclude and assume. */
  clauses?: { included: string[]; excluded: string[]; assumptions: string[] };
};

const h = (partner: number, senior: number, associate: number, paralegal: number) => ({ partner, senior, associate, paralegal });

export const PACKS: Record<string, Pack> = {
  legal: {
    offer: 'Fee proposal', desk: 'Pricing', total: 'Fee', calc: 'phases',
    terms: [
      { key: 'feeType', label: 'Fee arrangement', kind: 'text', hint: 'fixed, capped or estimate' },
      { key: 'discount', label: 'Further discount', kind: 'percent', hint: 'On top of any volume discount' },
      { key: 'disbursements', label: 'Expected disbursements', kind: 'money', hint: 'Court fees, counsel, searches. Shown apart from the fee.' },
    ],
    lines: [],
    guard: 'A proposal below the margin floor goes to someone allowed to approve it before the client sees it.',
    client: {
      title: 'Your fee proposal', intro: 'Here is how we propose to price your matter: the work, who does it and what is included.',
      accept: 'Accept this fee', counter: 'Propose a different fee', decline: 'Decline',
    },
    tools: ['conflicts', 'walls', 'tiers', 'comparables', 'bills'],
    phases: {
      Litigation: [
        { name: 'Assessment and pleadings', hours: h(4, 10, 16, 6) },
        { name: 'Discovery', hours: h(3, 12, 24, 16) },
        { name: 'Trial preparation', hours: h(8, 16, 20, 8) },
        { name: 'Trial', hours: h(16, 16, 12, 4) },
      ],
      Conveyancing: [
        { name: 'Instruction and searches', hours: h(0.5, 1, 3, 4) },
        { name: 'Transfer documents', hours: h(1, 2, 4, 3) },
        { name: 'Lodgement and registration', hours: h(0.5, 1, 2, 4) },
      ],
      'Deceased estate': [
        { name: 'Reporting and inventory', hours: h(1, 3, 6, 8) },
        { name: 'Liquidation and distribution account', hours: h(2, 4, 8, 6) },
        { name: 'Distribution and closing', hours: h(1, 2, 4, 4) },
      ],
      'Divorce and family': [
        { name: 'Consultation and pleadings', hours: h(2, 4, 8, 2) },
        { name: 'Negotiation or mediation', hours: h(4, 6, 6, 2) },
        { name: 'Settlement or trial', hours: h(6, 8, 8, 3) },
      ],
      'Commercial contract': [
        { name: 'Scoping', hours: h(1, 2, 2, 0) },
        { name: 'Drafting', hours: h(2, 6, 10, 1) },
        { name: 'Negotiation', hours: h(3, 6, 6, 0) },
        { name: 'Signing and closing', hours: h(0.5, 1, 2, 1) },
      ],
      '': [
        { name: 'Scoping', hours: h(1, 2, 2, 0) },
        { name: 'The work', hours: h(4, 8, 16, 4) },
        { name: 'Closing', hours: h(1, 1, 2, 1) },
      ],
    },
    clauses: {
      included: ['Meetings and calls with you', 'Correspondence with the other side', 'Drafting and reviewing documents', 'Reporting to you at each phase'],
      excluded: ['Appeals', 'Counsel and expert fees', 'Court and filing fees', 'Work on related matters'],
      assumptions: ['The matter does not go to trial', 'Documents arrive within 14 days of request', 'No more than two rounds of comments'],
    },
  },
  insurance: {
    offer: 'Settlement offer', desk: 'Settlements', total: 'Settlement', calc: 'settlement',
    terms: [],
    lines: [
      { label: 'Assessed loss', amount: 0, kind: 'charge' },
      { label: 'Less excess', amount: 0, kind: 'deduction' },
      { label: 'Less salvage value', amount: 0, kind: 'deduction' },
      { label: 'Less betterment', amount: 0, kind: 'deduction' },
    ],
    guard: "A settlement above the maker's approval limit goes to someone whose limit covers it.",
    client: {
      title: 'Our settlement offer', intro: 'Here is what we offer to settle your claim, and how we worked it out.',
      accept: 'Accept the offer', counter: 'Ask for a different amount', decline: 'Decline',
    },
    tools: ['walls', 'comparables'],
  },
  lending: {
    offer: 'Loan offer', desk: 'Offers', total: 'Loan amount', calc: 'loan',
    terms: [
      { key: 'principal', label: 'Loan amount', kind: 'money' },
      { key: 'rate', label: 'Interest rate a year', kind: 'percent' },
      { key: 'months', label: 'Term', kind: 'months' },
      { key: 'fee', label: 'Once-off fee', kind: 'money' },
      { key: 'income', label: "Applicant's monthly income", kind: 'money', hint: 'For the affordability check. Never shown to the applicant.' },
    ],
    lines: [],
    guard: 'An offer below the minimum rate, or above 40% of monthly income, goes to someone allowed to approve it.',
    client: {
      title: 'Your loan offer', intro: 'Here is the loan we can offer you, with every repayment worked out.',
      accept: 'Accept the offer', counter: 'Ask for different terms', decline: 'Decline',
    },
    tools: ['walls', 'comparables'],
  },
  customs: {
    offer: 'Clearing quote', desk: 'Quotes', total: 'Total payable', calc: 'landed',
    terms: [
      { key: 'value', label: 'Customs value', kind: 'money' },
      { key: 'dutyRate', label: 'Duty rate', kind: 'percent' },
      { key: 'vatRate', label: 'VAT rate', kind: 'percent' },
      { key: 'excise', label: 'Excise and levies', kind: 'money' },
      { key: 'agencyFee', label: 'Agency fee', kind: 'money' },
      { key: 'disbursements', label: 'Transport, storage and other costs', kind: 'money' },
    ],
    lines: [],
    guard: 'A quote with an agency fee below your minimum goes to someone allowed to approve it.',
    client: {
      title: 'Your clearing quote', intro: 'Here is what clearing this shipment will cost, from duty to delivery.',
      accept: 'Accept the quote', counter: 'Ask about the fee', decline: 'Decline',
    },
    tools: ['walls', 'tiers', 'comparables', 'bills'],
  },
  property: {
    offer: 'Lease offer', desk: 'Offers', total: 'Monthly rent', calc: 'lease',
    terms: [
      { key: 'asking', label: 'Advertised rent', kind: 'money' },
      { key: 'rent', label: 'Offered rent a month', kind: 'money' },
      { key: 'months', label: 'Lease term', kind: 'months' },
      { key: 'escalation', label: 'Yearly increase', kind: 'percent' },
      { key: 'depositMonths', label: 'Deposit (months of rent)', kind: 'number' },
      { key: 'income', label: "Tenant's monthly income", kind: 'money', hint: 'For the affordability check. Never shown to the tenant.' },
    ],
    lines: [],
    guard: 'Rent below the most discount you allow, or above a third of income, goes to someone allowed to approve it.',
    client: {
      title: 'Your lease offer', intro: 'Here are the terms we offer for the property, with every payment worked out.',
      accept: 'Accept the terms', counter: 'Propose different terms', decline: 'Decline',
    },
    tools: ['walls', 'comparables'],
  },
  hiring: {
    offer: 'Job offer', desk: 'Offers', total: 'Salary a year', calc: 'salary',
    terms: [
      { key: 'salary', label: 'Salary a year', kind: 'money' },
      { key: 'bandMax', label: 'Top of the salary band', kind: 'money', hint: 'Never shown to the candidate.' },
      { key: 'bonus', label: 'Target bonus', kind: 'percent' },
      { key: 'benefits', label: 'Benefits a year', kind: 'money', hint: 'Medical aid, pension and allowances' },
    ],
    lines: [],
    guard: 'An offer above the top of the band goes to someone allowed to approve it.',
    client: {
      title: 'Your offer', intro: 'We are pleased to offer you this role. Here is the package.',
      accept: 'Accept the offer', counter: 'Discuss the package', decline: 'Decline',
    },
    tools: ['walls', 'comparables'],
  },
};

export const packFor = (industry: Industry | string): Pack => PACKS[typeof industry === 'string' ? industry : industry.id] ?? PACKS.insurance;

// ---- Settings: rate card, guardrails ----
export type RateRole = { key: string; label: string; rate: number; cost: number };
export type CommercialSettings = {
  currency: string;
  rateCard: RateRole[];
  /** Least margin a fee may carry, in percent. */
  marginFloor: number;
  minRate: number;
  maxRentDiscount: number;
  minAgencyFee: number;
  /** Most of monthly income a repayment or rent may take, in percent. */
  maxIncomeShare: number;
  validDays: number;
};
export const DEFAULT_RATE_CARD: RateRole[] = [
  { key: 'partner', label: 'Partner', rate: 450, cost: 180 },
  { key: 'senior', label: 'Senior associate', rate: 300, cost: 120 },
  { key: 'associate', label: 'Associate', rate: 200, cost: 80 },
  { key: 'paralegal', label: 'Paralegal', rate: 90, cost: 35 },
];
export const DEFAULT_COMMERCIAL = (industry: string): CommercialSettings => ({
  currency: '', rateCard: DEFAULT_RATE_CARD, marginFloor: 35, minRate: 12, maxRentDiscount: 5, minAgencyFee: 0,
  maxIncomeShare: industry === 'property' ? 33 : 40, validDays: 30,
});
export async function commercialSettings(industry: string): Promise<CommercialSettings> {
  const saved = JSON.parse(await setting('commercial', '{}')) as Partial<CommercialSettings>;
  return { ...DEFAULT_COMMERCIAL(industry), ...saved };
}
export const saveCommercialSettings = (value: CommercialSettings) => setSetting('commercial', JSON.stringify(value));

// ---- Working out the numbers ----
export type OfferBody = {
  phases?: Phase[];
  lines?: Line[];
  terms?: Record<string, number | string>;
  included?: string[];
  excluded?: string[];
  assumptions?: string[];
  message?: string;
};
export type Worked = {
  lines: Line[];
  total: number;
  /** Only the firm sees these. */
  cost: number | null;
  margin: number | null;
  /** Extra figures for the screen, such as the monthly instalment. Client-safe unless `internal`. */
  figures: { label: string; value: string; internal?: boolean }[];
  /** Year by year or month by month, for loans and leases. */
  schedule?: { label: string; amount: number }[];
  guard: { ok: boolean; reason: string };
};
export type WorkContext = { settings: CommercialSettings; volumeDiscount: number; makerLimit: number | null };

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number, currency: string) => `${currency ? `${currency} ` : ''}${round2(n).toLocaleString('en', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const pct = (n: number) => `${round2(n).toLocaleString('en', { maximumFractionDigits: 1 })}%`;

export function work(calc: Calc, body: OfferBody, ctx: WorkContext): Worked {
  const t = body.terms ?? {};
  const c = ctx.settings.currency;
  switch (calc) {
    case 'phases': {
      const card = new Map(ctx.settings.rateCard.map((role) => [role.key, role]));
      let gross = 0;
      let cost = 0;
      let hours = 0;
      const lines: Line[] = [];
      for (const phase of body.phases ?? []) {
        let fee = 0;
        for (const [role, value] of Object.entries(phase.hours ?? {})) {
          const r = card.get(role);
          const hrs = Math.max(0, num(value));
          if (!r || !hrs) continue;
          fee += hrs * r.rate;
          cost += hrs * r.cost;
          hours += hrs;
        }
        gross += fee;
        lines.push({ label: phase.name || 'Phase', amount: round2(fee), kind: 'charge' });
      }
      const volume = (gross * ctx.volumeDiscount) / 100;
      if (volume) lines.push({ label: `Volume discount ${pct(ctx.volumeDiscount)}`, amount: round2(volume), kind: 'deduction' });
      const extra = ((gross - volume) * Math.min(100, Math.max(0, num(t.discount)))) / 100;
      if (extra) lines.push({ label: `Discount ${pct(num(t.discount))}`, amount: round2(extra), kind: 'deduction' });
      const total = round2(gross - volume - extra);
      const margin = total > 0 ? ((total - cost) / total) * 100 : null;
      const floor = ctx.settings.marginFloor;
      const feeType = String(t.feeType || 'fixed');
      const figures = [
        { label: 'Hours', value: round2(hours).toLocaleString('en') },
        { label: 'Blended rate an hour', value: hours ? money(Math.round(total / hours), c) : '–' },
        { label: 'Arrangement', value: feeType === 'capped' ? 'Capped fee' : feeType === 'estimate' ? 'Estimate, billed by the hour' : 'Fixed fee' },
        { label: 'Margin', value: margin === null ? '–' : pct(margin), internal: true },
        { label: 'Margin floor', value: pct(floor), internal: true },
      ];
      if (num(t.disbursements)) figures.push({ label: 'Disbursements, billed as incurred', value: money(num(t.disbursements), c) });
      const ok = margin !== null && margin >= floor;
      return {
        lines, total, cost: round2(cost), margin: margin === null ? null : round2(margin), figures,
        guard: { ok, reason: ok ? '' : margin === null ? 'There is no fee yet.' : `The margin is ${pct(margin)}, below the floor of ${pct(floor)}.` },
      };
    }
    case 'settlement': {
      const lines = (body.lines ?? []).map((line) => ({ label: line.label, amount: round2(Math.max(0, num(line.amount))), kind: line.kind }));
      const total = round2(lines.reduce((sum, line) => sum + (line.kind === 'charge' ? line.amount : line.kind === 'deduction' ? -line.amount : 0), 0));
      const ok = ctx.makerLimit === null || total <= ctx.makerLimit;
      return {
        lines, total: Math.max(0, total), cost: null, margin: null, figures: [],
        guard: { ok, reason: ok ? '' : `It is above your approval limit of ${money(ctx.makerLimit ?? 0, c)}.` },
      };
    }
    case 'loan': {
      const principal = Math.max(0, num(t.principal));
      const rate = Math.max(0, num(t.rate));
      const months = Math.max(1, Math.round(num(t.months)) || 1);
      const fee = Math.max(0, num(t.fee));
      const r = rate / 100 / 12;
      const instalment = r ? (principal * r) / (1 - (1 + r) ** -months) : principal / months;
      const repay = instalment * months;
      const income = num(t.income);
      const share = income ? (instalment / income) * 100 : null;
      const schedule: { label: string; amount: number }[] = [];
      let balance = principal;
      for (let year = 1; year <= Math.ceil(months / 12); year++) {
        let paid = 0;
        for (let m = 0; m < 12 && (year - 1) * 12 + m < months; m++) {
          const interest = balance * r;
          balance = Math.max(0, balance - (instalment - interest));
          paid += instalment;
        }
        schedule.push({ label: `Year ${year}: paid ${money(paid, c)}, owing after`, amount: round2(balance) });
      }
      const problems = [];
      if (rate < ctx.settings.minRate) problems.push(`the rate is below the minimum of ${pct(ctx.settings.minRate)}`);
      if (share !== null && share > ctx.settings.maxIncomeShare) problems.push(`the instalment takes ${pct(share)} of income, above ${pct(ctx.settings.maxIncomeShare)}`);
      return {
        lines: [
          { label: 'Loan amount', amount: round2(principal), kind: 'charge' },
          { label: `Interest over ${months} months at ${pct(rate)} a year`, amount: round2(repay - principal), kind: 'info' },
          ...(fee ? [{ label: 'Once-off fee', amount: round2(fee), kind: 'info' as const }] : []),
        ],
        total: round2(principal), cost: null, margin: null,
        figures: [
          { label: 'Monthly instalment', value: money(instalment, c) },
          { label: 'Total to repay', value: money(repay + fee, c) },
          { label: 'Term', value: `${months} months` },
          ...(share !== null ? [{ label: 'Share of income', value: pct(share), internal: true }] : []),
        ],
        schedule,
        guard: { ok: !problems.length, reason: problems.length ? `${problems.join(', and ')}.`.replace(/^./, (x) => x.toUpperCase()) : '' },
      };
    }
    case 'lease': {
      const asking = num(t.asking);
      const rent = Math.max(0, num(t.rent));
      const months = Math.max(1, Math.round(num(t.months)) || 12);
      const escalation = num(t.escalation);
      const deposit = rent * Math.max(0, num(t.depositMonths));
      const schedule: { label: string; amount: number }[] = [];
      let total = 0;
      for (let year = 0; year * 12 < months; year++) {
        const monthly = rent * (1 + escalation / 100) ** year;
        const inYear = Math.min(12, months - year * 12);
        total += monthly * inYear;
        schedule.push({ label: `Year ${year + 1}, a month`, amount: round2(monthly) });
      }
      const income = num(t.income);
      const share = income ? (rent / income) * 100 : null;
      const discount = asking ? ((asking - rent) / asking) * 100 : 0;
      const problems = [];
      if (discount > ctx.settings.maxRentDiscount) problems.push(`the rent is ${pct(discount)} below the advertised rent, more than the ${pct(ctx.settings.maxRentDiscount)} allowed`);
      if (share !== null && share > ctx.settings.maxIncomeShare) problems.push(`rent takes ${pct(share)} of income, above ${pct(ctx.settings.maxIncomeShare)}`);
      return {
        lines: [
          { label: 'Rent a month', amount: round2(rent), kind: 'charge' },
          ...(deposit ? [{ label: 'Deposit, held and returned under the lease', amount: round2(deposit), kind: 'info' as const }] : []),
        ],
        total: round2(rent), cost: null, margin: null,
        figures: [
          { label: 'Lease term', value: `${months} months` },
          { label: 'Rent over the lease', value: money(total, c) },
          { label: 'Due before moving in', value: money(rent + deposit, c) },
          ...(share !== null ? [{ label: 'Share of income', value: pct(share), internal: true }] : []),
        ],
        schedule,
        guard: { ok: !problems.length, reason: problems.length ? `${problems.join(', and ')}.`.replace(/^./, (x) => x.toUpperCase()) : '' },
      };
    }
    case 'landed': {
      const value = Math.max(0, num(t.value));
      const duty = (value * num(t.dutyRate)) / 100;
      const excise = Math.max(0, num(t.excise));
      const vat = ((value + duty + excise) * num(t.vatRate)) / 100;
      const agency = Math.max(0, num(t.agencyFee));
      const other = Math.max(0, num(t.disbursements));
      const volume = (agency * ctx.volumeDiscount) / 100;
      const lines: Line[] = [
        { label: `Duty at ${pct(num(t.dutyRate))}`, amount: round2(duty), kind: 'charge' },
        ...(excise ? [{ label: 'Excise and levies', amount: round2(excise), kind: 'charge' as const }] : []),
        { label: `VAT at ${pct(num(t.vatRate))}`, amount: round2(vat), kind: 'charge' },
        { label: 'Agency fee', amount: round2(agency), kind: 'charge' },
        ...(volume ? [{ label: `Volume discount ${pct(ctx.volumeDiscount)} on the agency fee`, amount: round2(volume), kind: 'deduction' as const }] : []),
        ...(other ? [{ label: 'Transport, storage and other costs', amount: round2(other), kind: 'charge' as const }] : []),
      ];
      const total = round2(duty + excise + vat + agency - volume + other);
      const fee = agency - volume;
      const ok = fee >= ctx.settings.minAgencyFee;
      return {
        lines, total, cost: null, margin: null,
        figures: [
          { label: 'Customs value', value: money(value, c) },
          { label: 'Landed cost', value: money(value + total, c) },
          { label: 'Taxes to customs', value: money(duty + excise + vat, c) },
        ],
        guard: { ok, reason: ok ? '' : `The agency fee of ${money(fee, c)} is below your minimum of ${money(ctx.settings.minAgencyFee, c)}.` },
      };
    }
    case 'salary': {
      const salary = Math.max(0, num(t.salary));
      const band = num(t.bandMax);
      const bonus = (salary * num(t.bonus)) / 100;
      const benefits = Math.max(0, num(t.benefits));
      const ok = !band || salary <= band;
      return {
        lines: [
          { label: 'Salary a year', amount: round2(salary), kind: 'charge' },
          ...(bonus ? [{ label: `Target bonus, ${pct(num(t.bonus))}`, amount: round2(bonus), kind: 'info' as const }] : []),
          ...(benefits ? [{ label: 'Benefits a year', amount: round2(benefits), kind: 'info' as const }] : []),
        ],
        total: round2(salary), cost: null, margin: null,
        figures: [
          { label: 'A month, before tax', value: money(salary / 12, c) },
          { label: 'Total package a year', value: money(salary + bonus + benefits, c) },
          ...(band ? [{ label: 'Place in the band', value: pct((salary / band) * 100), internal: true }] : []),
        ],
        guard: { ok, reason: ok ? '' : `The salary is above the top of the band (${money(band, c)}).` },
      };
    }
  }
}

/** What the client may see of a worked offer: never cost, margin, income or band. */
export const clientWorked = (worked: Worked) => ({
  lines: worked.lines, total: worked.total, schedule: worked.schedule ?? [],
  figures: worked.figures.filter((figure) => !figure.internal).map(({ label, value }) => ({ label, value })),
});

// ---- Clients: relationships, volume tiers, walls ----
export const clientKey = (name: string) => name.trim().toLowerCase();
export type Tier = { from: number; pct: number };

/** Billed spend for a client this calendar year (net of write-offs), and where it puts them on their tiers. */
export async function relationship(clientName: string) {
  const key = clientKey(clientName || '');
  if (!key) return null;
  const terms = await get('SELECT * FROM client_terms WHERE org_id = ? AND client_key = ?', orgId(), key);
  const year = `${new Date().getFullYear()}-01-01`;
  const spendRow = await get(
    `SELECT COALESCE(SUM(b.amount - b.written_off), 0) AS spend, COUNT(DISTINCT b.claim_id) AS files
     FROM bills b JOIN claims c ON c.id = b.claim_id WHERE b.org_id = ? AND b.billed_at >= ? AND lower(trim(c.claimant_name)) = ?`,
    orgId(), year, key,
  );
  const spend = Number(spendRow?.spend ?? 0);
  const tiers: Tier[] = terms ? (JSON.parse(terms.tiers_json) as Tier[]).sort((a, b) => a.from - b.from) : [];
  const current = [...tiers].reverse().find((tier) => spend >= tier.from) ?? null;
  const next = tiers.find((tier) => tier.from > spend) ?? null;
  return {
    key, name: (terms?.name as string) || clientName.trim(), hasTerms: Boolean(terms), id: (terms?.id as string) ?? null,
    spend, files: Number(spendRow?.files ?? 0), tiers, discount: current?.pct ?? 0,
    current, next, toNext: next ? next.from - spend : null,
  };
}

// ---- Comparables: what files like this one were agreed at ----
export async function comparables(claim: Row) {
  const rows = await all(
    `SELECT o.total, o.round, o.margin, c.ref, c.claimant_name, o.responded_at FROM offers o JOIN claims c ON c.id = o.claim_id
     WHERE o.org_id = ? AND o.status = 'accepted' AND c.id <> ? AND c.industry = ? AND (c.class_id IS ? OR c.class_id = ?)
     ORDER BY o.responded_at DESC LIMIT 25`,
    claim.org_id, claim.id, claim.industry, claim.class_id ?? null, claim.class_id ?? null,
  );
  const totals = rows.map((row) => Number(row.total)).sort((a, b) => a - b);
  if (!totals.length) return { count: 0, median: null, low: null, high: null, confidence: 0, items: [] };
  const median = totals.length % 2 ? totals[(totals.length - 1) / 2] : (totals[totals.length / 2 - 1] + totals[totals.length / 2]) / 2;
  const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
  const spread = Math.sqrt(totals.reduce((sum, n) => sum + (n - mean) ** 2, 0) / totals.length) / (mean || 1);
  // More matches and less spread give more confidence. Never certain.
  const confidence = Math.round(Math.max(10, Math.min(95, 45 + totals.length * 7 - spread * 60)));
  return {
    count: totals.length, median: round2(median), low: totals[0], high: totals[totals.length - 1], confidence,
    items: rows.slice(0, 6).map((row) => ({ ref: row.ref as string, total: Number(row.total), rounds: Number(row.round), margin: row.margin == null ? null : Number(row.margin), at: row.responded_at as string })),
  };
}
