import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Lock, Plus, Scale, Search, ShieldAlert, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { api, type Claim } from './api';
import { CopyLink, Tabs, Tag, useActions } from './parts';
import { Button, Field, formatDate, formatTime, inputClass, Loading, Notice, Sheet, useLoad } from './ui';

// ---- Shapes from the server ----
export type Term = { key: string; label: string; kind: 'money' | 'percent' | 'months' | 'number' | 'text'; hint?: string };
export type Line = { label: string; amount: number; kind: 'charge' | 'deduction' | 'info' };
export type Phase = { name: string; hours: Record<string, number> };
export type Pack = {
  offer: string; desk: string; total: string; calc: 'phases' | 'settlement' | 'loan' | 'lease' | 'landed' | 'salary';
  terms: Term[]; lines: Line[]; guard: string; tools: string[];
  client: { title: string; intro: string; accept: string; counter: string; decline: string };
  phases?: Record<string, Phase[]>; clauses?: { included: string[]; excluded: string[]; assumptions: string[] };
};
export type RateRole = { key: string; label: string; rate: number; cost: number };
export type CommercialSettings = { currency: string; rateCard: RateRole[]; marginFloor: number; minRate: number; maxRentDiscount: number; minAgencyFee: number; maxIncomeShare: number; validDays: number };
export type OfferBody = { phases?: Phase[]; lines?: Line[]; terms?: Record<string, number | string>; included?: string[]; excluded?: string[]; assumptions?: string[]; message?: string };
export type Worked = {
  lines: Line[]; total: number; cost: number | null; margin: number | null;
  figures: { label: string; value: string; internal?: boolean }[]; schedule?: { label: string; amount: number }[]; guard: { ok: boolean; reason: string };
};
type Offer = {
  id: string; round: number; status: string; statusLabel: string; body: OfferBody; worked: Worked; total: number; cost: number | null; margin: number | null;
  guardOk: boolean; guardReason: string; madeBy: string; madeById: string | null; approvedBy: string | null; approvedNote: string; approvedAt: string | null;
  sentAt: string | null; validUntil: string | null; response: string | null; clientAmount: number | null; clientNote: string; clientName: string;
  respondedVia: string | null; respondedAt: string | null; createdAt: string;
};
type Relationship = { key: string; name: string; hasTerms: boolean; spend: number; files: number; tiers: { from: number; pct: number }[]; discount: number; current: { from: number; pct: number } | null; next: { from: number; pct: number } | null; toNext: number | null } | null;
type Comparables = { count: number; median: number | null; low: number | null; high: number | null; confidence: number; items: { ref: string; total: number; rounds: number; margin: number | null; at: string }[] } | null;
type ConflictHit = { ref: string; role: 'client' | 'other' | 'mentioned'; status: string; opened: string; walled: boolean };
type ConflictCheck = { id: string; names: string[]; hits: { name: string; hits: ConflictHit[] }[]; outcome: 'clear' | 'conflict' | 'waived'; note: string; by: string; at: string } | null;
type Bill = { id: string; amount: number; writtenOff: number; note: string; billedAt: string; by: string };
type View = {
  hidden?: boolean; pack: Pack; settings: CommercialSettings; className: string; template: Phase[] | null; offers: Offer[];
  comparables: Comparables; relationship: Relationship; bills: Bill[] | null; conflict: ConflictCheck; suggestedNames: string[];
  me: { canMake: boolean; canApprove: boolean; canCheck: boolean; userId: string; limit: number | null };
};

export const money = (n: number | null | undefined, currency = '') =>
  n == null ? '–' : `${currency ? `${currency} ` : ''}${Number(n).toLocaleString('en', { maximumFractionDigits: 2 })}`;
const num = (text: string) => Number(String(text).replace(/[, ]/g, '')) || 0;
const OPEN = ['draft', 'approval', 'ready', 'sent'];

/** A ring that fills to a share, with a tick on it for the floor. */
export function Gauge({ value, floor, label, size = 88 }: { value: number | null; floor?: number; label: string; size?: number }) {
  const r = size / 2 - 7;
  const circ = 2 * Math.PI * r;
  const share = Math.max(0, Math.min(100, value ?? 0)) / 100;
  const below = floor !== undefined && value !== null && value < floor;
  const angle = ((floor ?? 0) / 100) * 2 * Math.PI - Math.PI / 2;
  return (
    <figure className="relative inline-grid place-items-center" style={{ width: size, height: size }} aria-label={`${label}: ${value === null ? 'none yet' : `${value.toFixed(1)}%`}${floor !== undefined ? `, floor ${floor}%` : ''}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(var(--line))" strokeWidth="7" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(var(--fg))" strokeWidth="7" strokeLinecap="round"
          strokeDasharray={`${circ * share} ${circ}`} strokeOpacity={below ? 0.45 : 1} className="transition-[stroke-dasharray] duration-500" />
      </svg>
      {floor !== undefined && (
        <span className="absolute h-3 w-[3px] rounded-full bg-fg" aria-hidden="true"
          style={{ left: size / 2 + Math.cos(angle) * r - 1.5, top: size / 2 + Math.sin(angle) * r - 6, transform: `rotate(${angle + Math.PI / 2}rad)` }} />
      )}
      <figcaption className="absolute text-center leading-tight">
        <span className="block text-[1.05rem] font-bold tabular-nums">{value === null ? '–' : `${value.toFixed(0)}%`}</span>
        <span className="block text-[0.62rem] uppercase tracking-wide text-muted">{label}</span>
      </figcaption>
    </figure>
  );
}

function Stat({ label, children, hint, internal }: { label: string; children: ReactNode; hint?: ReactNode; internal?: boolean }) {
  return (
    <div className="min-w-0 rounded-md border border-line bg-canvas/60 px-3 py-2.5">
      <p className="flex items-center gap-1 text-caption text-muted">{internal && <Lock className="size-3" aria-label="Only your organisation sees this" />}{label}</p>
      <p className="truncate text-[1.05rem] font-bold tabular-nums">{children}</p>
      {hint && <p className="text-micro text-muted">{hint}</p>}
    </div>
  );
}

/** The offer for one file: build it, clear it, send it, and follow the negotiation. Plus conflict checks and bills where the industry uses them. */
export function CommercialDesk({ claim }: { claim: Claim }) {
  const { data, error, reload } = useLoad(() => api<View>(`/claims/${claim.id}/commercial`), [claim.id]);
  const [tab, setTab] = useState<'offer' | 'conflicts' | 'bills'>('offer');
  if (error) return <Sheet title="Offers"><Notice tone="danger">{error}</Notice></Sheet>;
  if (!data) return <Sheet title="Offers"><Loading /></Sheet>;
  if (data.hidden) return null;
  const tools = data.pack.tools;
  const options: ['offer' | 'conflicts' | 'bills', ReactNode][] = [['offer', data.pack.offer]];
  if (tools.includes('conflicts')) options.push(['conflicts', <span key="c" className="inline-flex items-center gap-1">Conflict check{data.conflict ? <Check className="size-3.5" aria-label="done" /> : null}</span>]);
  if (tools.includes('bills')) options.push(['bills', `Bills${data.bills?.length ? ` (${data.bills.length})` : ''}`]);
  const latest = data.offers[0];
  return (
    <Sheet title={data.pack.desk === 'Pricing' ? 'Pricing and fee' : data.pack.offer} aside={latest ? <Tag strong={latest.status === 'accepted'}>{`Round ${latest.round}: ${latest.statusLabel}`}</Tag> : undefined}>
      {options.length > 1 && <Tabs value={tab} onChange={setTab} options={options} label="Commercial" />}
      {tab === 'offer' && <OfferPanel claim={claim} data={data} reload={reload} />}
      {tab === 'conflicts' && <ConflictPanel claim={claim} data={data} reload={reload} />}
      {tab === 'bills' && <BillsPanel claim={claim} data={data} reload={reload} />}
    </Sheet>
  );
}

// ---- The offer ----
function startingBody(data: View): OfferBody {
  const last = data.offers[0];
  if (last) return JSON.parse(JSON.stringify(last.body)) as OfferBody;
  const { pack } = data;
  const terms: Record<string, number | string> = {};
  if (pack.calc === 'phases') terms.feeType = 'fixed';
  if (pack.calc === 'loan') Object.assign(terms, { rate: data.settings.minRate + 2, months: 24 });
  if (pack.calc === 'lease') Object.assign(terms, { months: 12, escalation: 8, depositMonths: 2 });
  if (pack.calc === 'landed') Object.assign(terms, { vatRate: 15, agencyFee: data.settings.minAgencyFee });
  return {
    phases: pack.calc === 'phases' ? JSON.parse(JSON.stringify(data.template ?? [])) : undefined,
    lines: pack.calc === 'settlement' ? pack.lines.map((line) => ({ ...line })) : undefined,
    terms,
    included: pack.clauses?.included.slice(0, 3) ?? [],
    excluded: pack.clauses?.excluded.slice(0, 3) ?? [],
    assumptions: pack.clauses?.assumptions.slice(0, 2) ?? [],
    message: '',
  };
}

function OfferPanel({ claim, data, reload }: { claim: Claim; data: View; reload: () => Promise<void> }) {
  const actions = useActions();
  const { pack, settings, me } = data;
  const cur = settings.currency;
  const open = data.offers.find((offer) => OPEN.includes(offer.status));
  const latest = data.offers[0];
  const [editing, setEditing] = useState(!latest || latest.status === 'draft');
  const [body, setBody] = useState<OfferBody>(() => startingBody(data));
  const [worked, setWorked] = useState<Worked | null>(latest?.status === 'draft' ? latest.worked : null);
  const [note, setNote] = useState('');
  const [answer, setAnswer] = useState({ response: 'accepted', amount: '', note: '' });
  const [sent, setSent] = useState<{ link: string; emailed: boolean } | null>(null);
  const seq = useRef(0);

  // Work the numbers out on the server as the person types, so the preview is exactly what will be approved.
  useEffect(() => {
    if (!editing || !me.canMake) return;
    const mine = ++seq.current;
    const timer = setTimeout(() => {
      void api<Worked>(`/claims/${claim.id}/offers/preview`, { body }).then((result) => { if (mine === seq.current) setWorked(result); }, () => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [body, editing, claim.id, me.canMake]);

  const act = (key: string, path: string, payload?: unknown, message = '') => actions.run(key, async () => {
    const result = await api<{ warning?: string; link?: string; emailed?: boolean }>(`/claims/${claim.id}/${path}`, { body: payload ?? {} });
    if (result?.warning) actions.setProblem(result.warning);
    if (result?.link) setSent({ link: result.link, emailed: Boolean(result.emailed) });
    await reload();
  }, message);

  const save = async (finish: boolean) => {
    const ok = await actions.run('save', async () => {
      await api(`/claims/${claim.id}/offers/draft`, { method: 'PUT', body });
      if (finish) {
        const result = await api<{ warning?: string; status: string }>(`/claims/${claim.id}/offers/submit`, { body: {} });
        if (result.warning) actions.setProblem(result.warning);
      }
      await reload();
    }, finish ? '' : 'Draft saved.');
    if (ok && finish) setEditing(false);
  };

  const revise = () => {
    setBody(startingBody(data));
    setEditing(true);
  };

  const shown = editing ? worked : open?.worked ?? latest?.worked ?? null;

  return (
    <div className="grid gap-5">
      {actions.messages}
      <Headline data={data} worked={shown} />

      {editing && me.canMake ? (
        <div className="grid gap-5">
          <Builder data={data} body={body} setBody={setBody} worked={worked} />
          {worked && <Breakdown worked={worked} currency={cur} pack={pack} />}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="main" busy={actions.busy === 'save'} onClick={() => void save(true)} disabled={!worked || worked.total <= 0}>
              {worked && !worked.guard.ok ? 'Finish and ask for approval' : 'Finish, ready to send'} <ArrowRight className="size-4" aria-hidden="true" />
            </Button>
            <Button onClick={() => void save(false)} busy={actions.busy === 'save'}>Save draft</Button>
            {latest && latest.status !== 'draft' && <Button onClick={() => setEditing(false)}>Cancel</Button>}
          </div>
          <p className="text-caption text-muted">{pack.guard}</p>
        </div>
      ) : (
        <>
          {shown && <Breakdown worked={shown} currency={cur} pack={pack} />}
          <RoundActions
            claim={claim} data={data} open={open} latest={latest} actions={actions} act={act} note={note} setNote={setNote}
            answer={answer} setAnswer={setAnswer} sent={sent} revise={revise} edit={() => setEditing(true)}
          />
        </>
      )}

      {data.offers.some((offer) => offer.sentAt) && <Trail offers={data.offers} currency={cur} />}
    </div>
  );
}

function Headline({ data, worked }: { data: View; worked: Worked | null }) {
  const { pack, settings, comparables, relationship } = data;
  const cur = settings.currency;
  return (
    <div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-center">
      {pack.calc === 'phases' ? (
        <Gauge value={worked?.margin ?? null} floor={settings.marginFloor} label="margin" />
      ) : (
        <div className="grid size-[88px] place-items-center rounded-full border border-line"><Scale className="size-8" aria-hidden="true" /></div>
      )}
      <div className="grid gap-2 sm:grid-cols-3">
        <Stat label={pack.total}>{money(worked?.total ?? null, cur)}</Stat>
        {comparables && (
          <Stat label={`Agreed on ${comparables.count} like this`} hint={comparables.count ? `${money(comparables.low, cur)} to ${money(comparables.high, cur)}, ${comparables.confidence}% confidence` : 'None agreed yet'} internal>
            {comparables.count ? money(comparables.median, cur) : '–'}
          </Stat>
        )}
        {relationship && (
          <Stat label={relationship.name || 'Client'} internal hint={relationship.next ? `${money(relationship.toNext, cur)} more billed this year to reach ${relationship.next.pct}%` : relationship.hasTerms ? 'Top tier reached' : 'No volume terms'}>
            {relationship.discount ? `${relationship.discount}% volume discount` : `${money(relationship.spend, cur)} billed`}
          </Stat>
        )}
        {worked && !comparables && !relationship && worked.figures[0] && <Stat label={worked.figures[0].label}>{worked.figures[0].value}</Stat>}
      </div>
      {relationship?.next && (
        <div className="sm:col-span-2">
          <div className="h-1.5 overflow-hidden rounded-full bg-line" aria-hidden="true">
            <div className="h-full rounded-full bg-fg transition-all" style={{ width: `${Math.min(100, (relationship.spend / relationship.next.from) * 100)}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}

function Builder({ data, body, setBody, worked }: { data: View; body: OfferBody; setBody: (body: OfferBody) => void; worked: Worked | null }) {
  const { pack, settings } = data;
  const terms = body.terms ?? {};
  const setTerm = (key: string, value: number | string) => setBody({ ...body, terms: { ...terms, [key]: value } });
  return (
    <div className="grid gap-5">
      {pack.calc === 'phases' && <PhaseTable body={body} setBody={setBody} roles={settings.rateCard} worked={worked} currency={settings.currency} />}
      {pack.calc === 'settlement' && <LineEditor body={body} setBody={setBody} />}
      {pack.terms.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          {pack.terms.map((term) => (
            term.key === 'feeType' ? (
              <Field key={term.key} label={term.label}>
                <select className={inputClass} value={String(terms.feeType ?? 'fixed')} onChange={(e) => setTerm('feeType', e.target.value)}>
                  <option value="fixed">Fixed fee</option>
                  <option value="capped">Capped fee</option>
                  <option value="estimate">Estimate, billed by the hour</option>
                </select>
              </Field>
            ) : (
              <Field key={term.key} label={`${term.label}${term.kind === 'percent' ? ' (%)' : term.kind === 'months' ? ' (months)' : ''}`} hint={term.hint}>
                <input className={inputClass} inputMode="decimal" value={terms[term.key] ?? ''} onChange={(e) => setTerm(term.key, term.kind === 'text' ? e.target.value : num(e.target.value))} />
              </Field>
            )
          ))}
        </div>
      )}
      {pack.clauses && (
        <div className="grid gap-3 md:grid-cols-3">
          {(['included', 'excluded', 'assumptions'] as const).map((group) => (
            <Clauses key={group} title={group === 'included' ? 'Included' : group === 'excluded' ? 'Not included' : 'Assumptions'}
              options={pack.clauses![group]} value={body[group] ?? []} onChange={(value) => setBody({ ...body, [group]: value })} />
          ))}
        </div>
      )}
      <Field label="A note to the client" hint="Shown above the offer on their page.">
        <textarea className={cn(inputClass, 'min-h-20')} value={body.message ?? ''} onChange={(e) => setBody({ ...body, message: e.target.value })} />
      </Field>
    </div>
  );
}

function PhaseTable({ body, setBody, roles, worked, currency }: { body: OfferBody; setBody: (body: OfferBody) => void; roles: RateRole[]; worked: Worked | null; currency: string }) {
  const phases = body.phases ?? [];
  const set = (next: Phase[]) => setBody({ ...body, phases: next });
  const fees = worked?.lines.filter((line) => line.kind === 'charge') ?? [];
  const hours = (role: string) => phases.reduce((sum, phase) => sum + (Number(phase.hours[role]) || 0), 0);
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-[46rem] text-small">
        <thead>
          <tr className="border-b border-line text-left text-caption text-muted">
            <th className="px-3 py-2 font-semibold">Phase</th>
            {roles.map((role) => <th key={role.key} className="px-2 py-2 text-right font-semibold">{role.label}<span className="block font-normal">{money(role.rate, currency)}/h</span></th>)}
            <th className="px-3 py-2 text-right font-semibold">Fee</th>
            <th className="w-8" aria-label="Remove" />
          </tr>
        </thead>
        <tbody>
          {phases.map((phase, i) => (
            <tr key={i} className="border-b border-line/70">
              <td className="min-w-[13rem] px-2 py-1.5">
                <input aria-label="Phase name" className={cn(inputClass, 'min-h-9 py-1')} value={phase.name} onChange={(e) => set(phases.map((p, j) => (j === i ? { ...p, name: e.target.value } : p)))} />
              </td>
              {roles.map((role) => (
                <td key={role.key} className="px-1 py-1.5">
                  <input aria-label={`${role.label} hours for ${phase.name}`} inputMode="decimal" className={cn(inputClass, 'ml-auto min-h-9 w-[4.5rem] py-1 text-right tabular-nums')}
                    value={phase.hours[role.key] ?? ''} onChange={(e) => set(phases.map((p, j) => (j === i ? { ...p, hours: { ...p.hours, [role.key]: num(e.target.value) } } : p)))} />
                </td>
              ))}
              <td className="whitespace-nowrap px-3 py-1.5 text-right font-semibold tabular-nums">{money(fees[i]?.amount ?? null, currency)}</td>
              <td className="pr-2">
                <button type="button" className="grid size-8 place-items-center rounded-full hover:bg-fg hover:text-canvas" aria-label={`Remove ${phase.name}`} onClick={() => set(phases.filter((_, j) => j !== i))}>
                  <X className="size-4" aria-hidden="true" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="text-caption text-muted">
            <td className="px-3 py-2">
              <button type="button" className="inline-flex items-center gap-1 font-semibold text-fg underline-offset-2 hover:underline" onClick={() => set([...phases, { name: 'New phase', hours: {} }])}>
                <Plus className="size-3.5" aria-hidden="true" /> Add a phase
              </button>
            </td>
            {roles.map((role) => <td key={role.key} className="px-2 py-2 text-right tabular-nums">{hours(role.key) || ''}{hours(role.key) ? ' h' : ''}</td>)}
            <td colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function LineEditor({ body, setBody }: { body: OfferBody; setBody: (body: OfferBody) => void }) {
  const lines = body.lines ?? [];
  const set = (next: Line[]) => setBody({ ...body, lines: next });
  return (
    <div className="grid gap-2">
      {lines.map((line, i) => (
        <div key={i} className="grid grid-cols-[1fr_9rem_8.5rem_auto] items-center gap-2">
          <input aria-label="What it is" className={inputClass} value={line.label} onChange={(e) => set(lines.map((l, j) => (j === i ? { ...l, label: e.target.value } : l)))} />
          <input aria-label={`Amount for ${line.label}`} inputMode="decimal" className={cn(inputClass, 'text-right tabular-nums')} value={line.amount || ''} onChange={(e) => set(lines.map((l, j) => (j === i ? { ...l, amount: num(e.target.value) } : l)))} />
          <select aria-label={`Kind of ${line.label}`} className={inputClass} value={line.kind} onChange={(e) => set(lines.map((l, j) => (j === i ? { ...l, kind: e.target.value as Line['kind'] } : l)))}>
            <option value="charge">Adds</option>
            <option value="deduction">Takes off</option>
            <option value="info">For information</option>
          </select>
          <button type="button" className="grid size-9 place-items-center rounded-full hover:bg-fg hover:text-canvas" aria-label={`Remove ${line.label}`} onClick={() => set(lines.filter((_, j) => j !== i))}>
            <Trash2 className="size-4" aria-hidden="true" />
          </button>
        </div>
      ))}
      <button type="button" className="inline-flex w-fit items-center gap-1 text-small font-semibold underline-offset-2 hover:underline" onClick={() => set([...lines, { label: '', amount: 0, kind: 'charge' }])}>
        <Plus className="size-4" aria-hidden="true" /> Add a line
      </button>
    </div>
  );
}

function Clauses({ title, options, value, onChange }: { title: string; options: string[]; value: string[]; onChange: (value: string[]) => void }) {
  const [extra, setExtra] = useState('');
  const all = [...new Set([...options, ...value])];
  return (
    <fieldset className="rounded-md border border-line p-3">
      <legend className="px-1 text-caption font-semibold">{title}</legend>
      <div className="flex flex-wrap gap-1.5">
        {all.map((text) => {
          const on = value.includes(text);
          return (
            <button key={text} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((v) => v !== text) : [...value, text])}
              className={cn('rounded-full border px-2.5 py-1 text-left text-caption transition-colors', on ? 'border-fg bg-fg text-canvas' : 'border-line text-muted hover:border-fg hover:text-fg')}>
              {text}
            </button>
          );
        })}
      </div>
      <form className="mt-2 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (extra.trim()) { onChange([...value, extra.trim()]); setExtra(''); } }}>
        <input aria-label={`Add to ${title}`} placeholder="Add your own" className={cn(inputClass, 'min-h-8 py-1 text-caption')} value={extra} onChange={(e) => setExtra(e.target.value)} />
      </form>
    </fieldset>
  );
}

function Breakdown({ worked, currency, pack }: { worked: Worked; currency: string; pack: Pack }) {
  return (
    <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
      <div className="rounded-md border border-line">
        <ul className="divide-y divide-line/70 text-small">
          {worked.lines.map((line, i) => (
            <li key={i} className={cn('flex items-baseline justify-between gap-3 px-3 py-2', line.kind === 'info' && 'text-muted')}>
              <span>{line.label}</span>
              <span className="tabular-nums">{line.kind === 'deduction' ? '− ' : ''}{money(line.amount, currency)}</span>
            </li>
          ))}
          <li className="flex items-baseline justify-between gap-3 px-3 py-2.5 font-bold">
            <span>{pack.total}</span><span className="text-[1.1rem] tabular-nums">{money(worked.total, currency)}</span>
          </li>
        </ul>
      </div>
      <div className="grid content-start gap-2">
        <div className="grid grid-cols-2 gap-2">
          {worked.figures.map((figure) => <Stat key={figure.label} label={figure.label} internal={figure.internal}>{figure.value}</Stat>)}
        </div>
        {worked.schedule && worked.schedule.length > 0 && (
          <details className="rounded-md border border-line px-3 py-2 text-caption">
            <summary className="cursor-pointer font-semibold">Schedule</summary>
            <ul className="mt-2 grid gap-1">{worked.schedule.map((row) => <li key={row.label} className="flex justify-between gap-2"><span>{row.label}</span><span className="tabular-nums">{money(row.amount, currency)}</span></li>)}</ul>
          </details>
        )}
        <div className={cn('flex items-start gap-2 rounded-md px-3 py-2 text-small', worked.guard.ok ? 'border border-line' : 'bg-fg text-canvas')} role="status">
          {worked.guard.ok ? <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
          <span>{worked.guard.ok ? 'Inside the guardrails. It can go straight to the client.' : `Needs approval: ${worked.guard.reason}`}</span>
        </div>
      </div>
    </div>
  );
}

type ActionsApi = ReturnType<typeof useActions>;
function RoundActions({ claim, data, open, latest, actions, act, note, setNote, answer, setAnswer, sent, revise, edit }: {
  claim: Claim; data: View; open?: Offer; latest?: Offer; actions: ActionsApi;
  act: (key: string, path: string, payload?: unknown, message?: string) => Promise<boolean>;
  note: string; setNote: (v: string) => void; answer: { response: string; amount: string; note: string }; setAnswer: (v: { response: string; amount: string; note: string }) => void;
  sent: { link: string; emailed: boolean } | null; revise: () => void; edit: () => void;
}) {
  const { me, pack, settings } = data;
  const cur = settings.currency;
  if (!latest) {
    return me.canMake ? <Button variant="main" onClick={edit}>Prepare the {pack.offer.toLowerCase()}</Button> : <p className="text-small text-muted">No {pack.offer.toLowerCase()} yet.</p>;
  }
  if (open?.status === 'draft') {
    return me.canMake ? <Button variant="main" onClick={edit}>Carry on with the draft</Button> : <p className="text-small text-muted">{open.madeBy} is preparing it.</p>;
  }
  if (open?.status === 'approval') {
    const mine = open.madeById === me.userId;
    return (
      <div className="grid gap-2 rounded-md border border-fg p-3">
        <p className="text-small"><strong>Waiting for approval.</strong> {open.guardReason} Prepared by {open.madeBy}.</p>
        {me.canApprove && !mine ? (
          <>
            <Field label="Note"><input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Needed to send it back" /></Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="main" busy={actions.busy === 'approve'} onClick={() => void act('approve', `offers/${open.id}/approve`, { note }, 'Approved. It can be sent.')}>Approve</Button>
              <Button busy={actions.busy === 'reject'} onClick={() => void act('reject', `offers/${open.id}/reject`, { note }, 'Sent back.')}>Send back</Button>
            </div>
          </>
        ) : <p className="text-caption text-muted">{mine ? 'Someone else must approve what you prepared.' : 'Someone allowed to approve offers will clear it.'}</p>}
        {me.canMake && mine && <Button className="w-fit" onClick={() => void act('withdraw', 'offers/withdraw', {}, 'Withdrawn.')}>Withdraw</Button>}
      </div>
    );
  }
  if (open?.status === 'ready') {
    return (
      <div className="grid gap-2 rounded-md border border-line p-3">
        <p className="text-small"><strong>Ready to send.</strong>{open.approvedBy ? ` Approved by ${open.approvedBy}.` : ' Inside the guardrails.'} The client sees it on their private page{claim.contactEmail ? `, and gets an email at ${claim.contactEmail}` : ''}.</p>
        {me.canMake && (
          <div className="flex flex-wrap gap-2">
            <Button variant="main" busy={actions.busy === 'send'} onClick={() => void act('send', 'offers/send', {}, 'Sent to the client.')}>Send to the client <ArrowRight className="size-4" aria-hidden="true" /></Button>
            <Button onClick={() => void act('withdraw', 'offers/withdraw', {}, 'Withdrawn.')}>Withdraw</Button>
          </div>
        )}
      </div>
    );
  }
  if (open?.status === 'sent') {
    return (
      <div className="grid gap-3 rounded-md border border-line p-3">
        <p className="text-small"><strong>With the client</strong> since {formatDate(open.sentAt)}, valid until {formatDate(open.validUntil)}.</p>
        {sent && <div className="grid gap-1"><CopyLink link={sent.link} label="Copy their link" />{!sent.emailed && <p className="text-caption text-muted">No email was sent. Share the link with them.</p>}</div>}
        {me.canMake && (
          <details className="text-small">
            <summary className="cursor-pointer font-semibold">They answered by phone or in a meeting</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-[10rem_10rem_1fr_auto] sm:items-end">
              <Field label="Answer">
                <select className={inputClass} value={answer.response} onChange={(e) => setAnswer({ ...answer, response: e.target.value })}>
                  <option value="accepted">Accepted</option><option value="countered">Countered</option><option value="declined">Declined</option>
                </select>
              </Field>
              <Field label="Their figure"><input className={inputClass} inputMode="decimal" disabled={answer.response !== 'countered'} value={answer.amount} onChange={(e) => setAnswer({ ...answer, amount: e.target.value })} /></Field>
              <Field label="What they said"><input className={inputClass} value={answer.note} onChange={(e) => setAnswer({ ...answer, note: e.target.value })} /></Field>
              <Button busy={actions.busy === 'answer'} onClick={() => void act('answer', 'offers/answer', { response: answer.response, amount: num(answer.amount) || undefined, note: answer.note }, 'Recorded.')}>Record</Button>
            </div>
          </details>
        )}
        {me.canMake && <Button className="w-fit" onClick={revise}>Revise the offer</Button>}
      </div>
    );
  }
  // Nothing open: the last round was answered or withdrawn.
  if (latest.status === 'countered') {
    const delta = (latest.clientAmount ?? 0) - latest.total;
    return (
      <div className="ink grid gap-2 rounded-md p-4">
        <p className="text-small font-semibold">The client countered round {latest.round}</p>
        <p className="text-[1.4rem] font-bold tabular-nums">{money(latest.clientAmount, cur)} <span className="text-small font-semibold opacity-75">({delta >= 0 ? '+' : '−'}{money(Math.abs(delta), cur)} on your {money(latest.total, cur)})</span></p>
        {latest.clientNote && <p className="text-small">“{latest.clientNote}”{latest.clientName ? `, ${latest.clientName}` : ''}</p>}
        {me.canMake && <Button variant="main" className="mt-1 w-fit" onClick={revise}>Answer with a new round <ArrowRight className="size-4" aria-hidden="true" /></Button>}
      </div>
    );
  }
  if (latest.status === 'accepted') {
    return (
      <div className="flex items-start gap-3 rounded-md border-2 border-fg p-4">
        <Check className="mt-1 size-5 shrink-0" aria-hidden="true" />
        <div>
          <p className="font-bold">Accepted at {money(latest.total, cur)}</p>
          <p className="text-small text-muted">{latest.clientName ? `By ${latest.clientName}, ` : ''}{latest.respondedVia === 'client' ? 'on their page' : latest.respondedVia}, {formatTime(latest.respondedAt)}. Round {latest.round}{latest.approvedBy ? `, approved by ${latest.approvedBy}` : ''}.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <p className="text-small"><strong>{latest.statusLabel}.</strong>{latest.clientNote ? ` “${latest.clientNote}”` : ''}</p>
      {me.canMake && <Button className="w-fit" onClick={revise}>Prepare a new round</Button>}
    </div>
  );
}

function Trail({ offers, currency }: { offers: Offer[]; currency: string }) {
  const rounds = offers.filter((offer) => offer.sentAt).slice().reverse();
  return (
    <section>
      <h3 className="mb-2 text-small font-semibold">The negotiation</h3>
      <ol className="relative grid gap-3 border-l border-line pl-5">
        {rounds.map((offer) => (
          <li key={offer.id} className="relative">
            <span className={cn('absolute -left-[1.6rem] top-1 grid size-3 place-items-center rounded-full border-2 border-fg', offer.status === 'accepted' ? 'bg-fg' : 'bg-paper')} aria-hidden="true" />
            <p className="text-small"><strong>Round {offer.round}</strong>: {money(offer.total, currency)} sent {formatDate(offer.sentAt)} by {offer.madeBy}{offer.approvedBy ? `, cleared by ${offer.approvedBy}` : ''}</p>
            {offer.response && (
              <p className="text-caption text-muted">
                {offer.response === 'countered' ? `Countered at ${money(offer.clientAmount, currency)}` : offer.response === 'accepted' ? 'Accepted' : 'Declined'}
                {offer.clientName ? ` by ${offer.clientName}` : ''}, {formatDate(offer.respondedAt)}{offer.clientNote ? `: “${offer.clientNote}”` : ''}
              </p>
            )}
            {!offer.response && <p className="text-caption text-muted">{offer.statusLabel}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ---- Conflict check ----
function ConflictPanel({ claim, data, reload }: { claim: Claim; data: View; reload: () => Promise<void> }) {
  const actions = useActions();
  const [names, setNames] = useState<string[]>(() => (data.conflict?.names.length ? data.conflict.names : data.suggestedNames.length ? data.suggestedNames : ['']));
  const [results, setResults] = useState<{ name: string; hits: ConflictHit[] }[] | null>(null);
  const [record, setRecord] = useState({ outcome: 'clear', note: '' });
  const clean = names.map((n) => n.trim()).filter(Boolean);
  const total = results?.reduce((sum, r) => sum + r.hits.length, 0) ?? 0;
  const roleWord = { client: 'as a client', other: 'as the other party', mentioned: 'in documents' };
  return (
    <div className="grid gap-4">
      {actions.messages}
      {data.conflict && (
        <div className={cn('flex items-start gap-2 rounded-md px-3 py-2 text-small', data.conflict.outcome === 'clear' ? 'border border-line' : 'bg-fg text-canvas')}>
          {data.conflict.outcome === 'clear' ? <Check className="mt-0.5 size-4" aria-hidden="true" /> : <ShieldAlert className="mt-0.5 size-4" aria-hidden="true" />}
          <span><strong>{data.conflict.outcome === 'clear' ? 'Cleared' : data.conflict.outcome === 'waived' ? 'Conflict waived' : 'Conflict recorded'}</strong> by {data.conflict.by}, {formatTime(data.conflict.at)}, for {data.conflict.names.join(', ')}.{data.conflict.note ? ` ${data.conflict.note}` : ''}</span>
        </div>
      )}
      <p className="text-small text-muted">Searches every {claim.industry.words.file} in the firm, including ones you cannot open, for the client, the other side and anyone connected. You see only where a name appears, never the file.</p>
      <div className="grid gap-2">
        {names.map((name, i) => (
          <div key={i} className="flex gap-2">
            <input aria-label={`Name ${i + 1}`} className={inputClass} value={name} placeholder="A person or company" onChange={(e) => setNames(names.map((n, j) => (j === i ? e.target.value : n)))} />
            {names.length > 1 && <button type="button" className="grid size-10 shrink-0 place-items-center rounded-full hover:bg-fg hover:text-canvas" aria-label={`Remove ${name || 'name'}`} onClick={() => setNames(names.filter((_, j) => j !== i))}><X className="size-4" aria-hidden="true" /></button>}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setNames([...names, ''])}><Plus className="size-4" aria-hidden="true" /> Add a name</Button>
          <Button variant="main" disabled={!clean.length || !data.me.canCheck} busy={actions.busy === 'search'} onClick={() => void actions.run('search', async () => setResults(await api(`/conflicts/search`, { body: { names: clean, claimId: claim.id } })))}>
            <Search className="size-4" aria-hidden="true" /> Search
          </Button>
        </div>
      </div>
      {results && (
        <div className="grid gap-3">
          <p className="text-small font-semibold">{total ? `${total} possible ${total === 1 ? 'match' : 'matches'}` : 'No matches anywhere in the firm.'}</p>
          {results.filter((r) => r.hits.length).map((r) => (
            <div key={r.name} className="rounded-md border border-line">
              <p className="border-b border-line px-3 py-1.5 text-caption font-semibold">{r.name}</p>
              <ul className="divide-y divide-line/70 text-small">
                {r.hits.map((hit) => (
                  <li key={hit.ref + hit.role} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                    <span><strong className="tabular-nums">{hit.ref}</strong> {roleWord[hit.role]}</span>
                    <span className="flex gap-1.5">{hit.walled && <Tag>Behind a wall</Tag>}<Tag>{hit.status}</Tag><span className="text-caption text-muted">{formatDate(hit.opened)}</span></span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="grid gap-2 rounded-md border border-line p-3 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
            <Field label="Outcome">
              <select className={inputClass} value={record.outcome} onChange={(e) => setRecord({ ...record, outcome: e.target.value })}>
                <option value="clear">No conflict</option><option value="conflict">There is a conflict</option><option value="waived">Conflict, waived with consent</option>
              </select>
            </Field>
            <Field label="Note"><input className={inputClass} value={record.note} onChange={(e) => setRecord({ ...record, note: e.target.value })} placeholder={record.outcome === 'clear' ? 'Optional' : 'Required'} /></Field>
            <Button variant="main" busy={actions.busy === 'record'} onClick={() => void actions.run('record', async () => { await api(`/claims/${claim.id}/conflicts`, { body: { names: clean, ...record } }); setResults(null); await reload(); }, 'Recorded on the file and in the audit trail.')}>Record</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Bills and realisation ----
function BillsPanel({ claim, data, reload }: { claim: Claim; data: View; reload: () => Promise<void> }) {
  const actions = useActions();
  const [bill, setBill] = useState({ amount: '', writtenOff: '', note: '' });
  const cur = data.settings.currency;
  const bills = data.bills ?? [];
  const agreed = data.offers.find((offer) => offer.status === 'accepted')?.total ?? null;
  const billed = bills.reduce((sum, b) => sum + b.amount, 0);
  const off = bills.reduce((sum, b) => sum + b.writtenOff, 0);
  const realisation = useMemo(() => (agreed ? ((billed - off) / agreed) * 100 : null), [agreed, billed, off]);
  return (
    <div className="grid gap-4">
      {actions.messages}
      <div className="grid gap-3 sm:grid-cols-[auto_1fr] sm:items-center">
        <Gauge value={realisation} label="realised" />
        <div className="grid gap-2 sm:grid-cols-3">
          <Stat label="Agreed">{money(agreed, cur)}</Stat>
          <Stat label="Billed">{money(billed, cur)}</Stat>
          <Stat label="Written off">{money(off, cur)}</Stat>
        </div>
      </div>
      {bills.length > 0 && (
        <ul className="divide-y divide-line/70 rounded-md border border-line text-small">
          {bills.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span>{formatDate(b.billedAt)}{b.note ? `, ${b.note}` : ''}</span>
              <span className="flex items-center gap-3 tabular-nums">{money(b.amount, cur)}{b.writtenOff ? ` (−${money(b.writtenOff, cur)})` : ''}
                {data.me.canMake && <button type="button" aria-label="Remove this bill" className="grid size-8 place-items-center rounded-full hover:bg-fg hover:text-canvas" onClick={() => void actions.run('del', async () => { await api(`/bills/${b.id}`, { method: 'DELETE' }); await reload(); })}><Trash2 className="size-4" aria-hidden="true" /></button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.me.canMake && (
        <form className="grid gap-2 sm:grid-cols-[9rem_9rem_1fr_auto] sm:items-end" onSubmit={(e) => {
          e.preventDefault();
          void actions.run('bill', async () => {
            await api(`/claims/${claim.id}/bills`, { body: { amount: num(bill.amount), writtenOff: num(bill.writtenOff), note: bill.note } });
            setBill({ amount: '', writtenOff: '', note: '' });
            await reload();
          }, 'Bill recorded.');
        }}>
          <Field label="Billed"><input className={inputClass} inputMode="decimal" value={bill.amount} onChange={(e) => setBill({ ...bill, amount: e.target.value })} /></Field>
          <Field label="Written off"><input className={inputClass} inputMode="decimal" value={bill.writtenOff} onChange={(e) => setBill({ ...bill, writtenOff: e.target.value })} /></Field>
          <Field label="Note"><input className={inputClass} value={bill.note} onChange={(e) => setBill({ ...bill, note: e.target.value })} placeholder="Invoice number" /></Field>
          <Button type="submit" variant="main" busy={actions.busy === 'bill'}>Record</Button>
        </form>
      )}
      <p className="text-caption text-muted">Only bills recorded here count towards the client's volume tiers, net of write-offs. Estimates and payments do not.</p>
    </div>
  );
}
