import { useState, type FormEvent } from 'react';
import { Lock, Plus, ShieldAlert, Trash2, X } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, can } from '../api';
import { Gauge, money, type CommercialSettings, type Pack, type RateRole } from '../Commercial';
import { Empty, Tabs, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Summary = { won: number; lost: number; winRate: number | null; value: number; margin: number | null; rounds: number | null; concession: number | null; realisation: number | null };
type Insight = {
  days: number; currency: string; marginFloor: number; pack: Pack; overall: Summary; open: { count: number; value: number };
  byClass: (Summary & { name: string; watch: string[] })[]; weeks: { week: string; won: number; lost: number }[];
};
type Client = { id: string | null; key: string; name: string; spend: number; files: number; tiers: { from: number; pct: number }[]; discount: number; next: { from: number; pct: number } | null; toNext: number | null; note: string };
type Wall = { id: string; name: string; clientName: string; reason: string; members: { id: string; name: string }[]; files: number; createdBy: string; createdAt: string };

const pct = (n: number | null) => (n === null ? '–' : `${n.toFixed(n < 10 ? 1 : 0)}%`);
const num = (text: string) => Number(String(text).replace(/[, ]/g, '')) || 0;

/**
 * The commercial desk for the whole organisation. For a law firm this is pricing: win rate, margin against the floor,
 * realisation, where value leaks, client volume terms, ethical walls and the rate card. Other industries get the same
 * desk in their own words.
 */
export function CommercialPage() {
  const { meta, user } = useOutletContext<ShellContext>();
  const tools = meta.commercial.tools;
  const options: ['insight' | 'clients' | 'walls' | 'rates', string][] = [];
  if (can(user, 'reports.view')) options.push(['insight', 'Insight']);
  if (tools.includes('tiers')) options.push(['clients', 'Clients and volume']);
  if (can(user, 'walls.manage')) options.push(['walls', meta.industry.id === 'legal' ? 'Ethical walls' : 'Walls']);
  if (can(user, 'pricing.manage')) options.push(['rates', meta.industry.id === 'legal' ? 'Rate card and guardrails' : 'Guardrails']);
  const [tab, setTab] = useState(options[0]?.[0] ?? 'insight');
  return (
    <>
      <PageTitle title={meta.commercial.desk} />
      {options.length > 1 && <Tabs value={tab} onChange={setTab} options={options} label={meta.commercial.desk} />}
      {tab === 'insight' && <InsightTab />}
      {tab === 'clients' && <ClientsTab canEdit={can(user, 'pricing.manage')} />}
      {tab === 'walls' && <WallsTab />}
      {tab === 'rates' && <RatesTab industry={meta.industry.id} />}
    </>
  );
}

function Big({ label, value, note, internal }: { label: string; value: string; note?: string; internal?: boolean }) {
  return (
    <div className="rounded-sm bg-paper p-4 shadow-outline">
      <p className="flex items-center gap-1 text-caption text-muted">{internal && <Lock className="size-3" aria-hidden="true" />}{label}</p>
      <p className="mt-1 truncate whitespace-nowrap text-[clamp(1.35rem,1rem+0.9vw,2rem)] font-bold leading-none tabular-nums" title={value}>{value}</p>
      {note && <p className="mt-1.5 text-caption text-muted">{note}</p>}
    </div>
  );
}

function InsightTab() {
  const { meta } = useOutletContext<ShellContext>();
  const [days, setDays] = useState<'30' | '90' | '365'>('90');
  const { data, error } = useLoad(() => api<Insight>(`/commercial/insights?days=${days}`), [days]);
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const o = data.overall;
  const cur = data.currency;
  const phases = data.pack.calc === 'phases';
  const max = Math.max(1, ...data.weeks.map((w) => w.won + w.lost));
  const leaks = data.byClass.filter((row) => row.watch.length);
  return (
    <div className="grid gap-4">
      <Tabs value={days} onChange={setDays} options={[['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']]} label="Period" />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <div className="flex items-center gap-4 rounded-sm bg-paper p-4 shadow-outline xl:col-span-1">
          <Gauge value={o.winRate} label="won" />
          <p className="text-small text-muted">{o.won} accepted<br />{o.lost} declined</p>
        </div>
        <Big label={`Agreed ${meta.commercial.offer.toLowerCase()}s`} value={money(Math.round(o.value), cur)} note={`${data.open.count} open, ${money(Math.round(data.open.value), cur)} with clients`} />
        {phases && <Big internal label="Average margin" value={pct(o.margin)} note={`Floor ${data.marginFloor}%`} />}
        <Big label="Given away in negotiation" value={pct(o.concession)} note={o.rounds ? `${o.rounds.toFixed(1)} rounds on average to agree` : 'From first offer to agreed'} />
        {data.pack.tools.includes('bills') && <Big label="Realisation" value={pct(o.realisation)} note="Billed, less write-offs, against agreed" />}
      </div>

      {leaks.length > 0 && (
        <Sheet title="Watch">
          <ul className="grid gap-2">
            {leaks.map((row) => (
              <li key={row.name} className="flex flex-wrap items-start gap-2 rounded-md bg-fg px-3 py-2 text-small text-canvas">
                <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <strong>{row.name}</strong><span>{row.watch.join('. ')}.</span>
              </li>
            ))}
          </ul>
        </Sheet>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_1.4fr]">
        <Sheet title="Won and lost, by week">
          {data.weeks.some((w) => w.won + w.lost) ? (
            <div className="flex h-40 items-end gap-1.5" role="img" aria-label="Offers won and lost by week">
              {data.weeks.map((w) => (
                <div key={w.week} className="flex h-full flex-1 flex-col items-center justify-end gap-0.5" title={`Week of ${w.week}: ${w.won} won, ${w.lost} lost`}>
                  <div className="w-full rounded-t-md bg-fg" style={{ height: `${(w.won / max) * 100}%` }} />
                  <div className="w-full rounded-b-md bg-line" style={{ height: `${(w.lost / max) * 100}%` }} />
                </div>
              ))}
            </div>
          ) : <p className="text-small text-muted">Nothing answered in this period.</p>}
          <p className="mt-2 flex gap-4 text-caption text-muted"><span><span className="mr-1 inline-block size-2 rounded-full bg-fg" />Won</span><span><span className="mr-1 inline-block size-2 rounded-full bg-line" />Lost</span></p>
        </Sheet>
        <Sheet title={`By ${meta.industry.words.kind.toLowerCase()}`}>
          {data.byClass.length ? (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] text-small">
                <thead><tr className="border-b border-line text-left text-caption text-muted">
                  <th className="py-1.5 font-semibold">Type</th><th className="py-1.5 text-right font-semibold">Won</th><th className="py-1.5 text-right font-semibold">Win rate</th>
                  <th className="py-1.5 text-right font-semibold">Value</th>{phases && <th className="py-1.5 text-right font-semibold">Margin</th>}
                  {data.pack.tools.includes('bills') && <th className="py-1.5 text-right font-semibold">Realised</th>}
                </tr></thead>
                <tbody>
                  {data.byClass.map((row) => (
                    <tr key={row.name} className="border-b border-line/60">
                      <td className="py-1.5">{row.name}</td><td className="py-1.5 text-right tabular-nums">{row.won}/{row.won + row.lost}</td>
                      <td className="py-1.5 text-right tabular-nums">{pct(row.winRate)}</td><td className="py-1.5 text-right tabular-nums">{money(row.value, cur)}</td>
                      {phases && <td className={cn('py-1.5 text-right tabular-nums', row.margin !== null && row.margin < data.marginFloor && 'font-bold underline')}>{pct(row.margin)}</td>}
                      {data.pack.tools.includes('bills') && <td className="py-1.5 text-right tabular-nums">{pct(row.realisation)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-small text-muted">Nothing answered in this period.</p>}
        </Sheet>
      </div>
    </div>
  );
}

// ---- Clients and volume tiers ----
function ClientsTab({ canEdit }: { canEdit: boolean }) {
  const { meta } = useOutletContext<ShellContext>();
  const { data, error, reload } = useLoad(() => api<Client[]>('/commercial/clients'));
  const { data: pack } = useLoad(() => api<{ settings: CommercialSettings }>('/commercial/pack'));
  const actions = useActions();
  const [draft, setDraft] = useState<{ name: string; tiers: { from: string; pct: string }[]; note: string } | null>(null);
  const cur = pack?.settings.currency ?? '';
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    void actions.run('save', async () => {
      await api('/commercial/clients', { method: 'PUT', body: { name: draft.name, note: draft.note, tiers: draft.tiers.filter((t) => t.pct).map((t) => ({ from: num(t.from), pct: num(t.pct) })) } });
      setDraft(null);
      await reload();
    }, 'Saved.');
  };
  return (
    <div className="grid gap-4">
      {actions.messages}
      <p className="max-w-prose text-small text-muted">Set discount tiers once on a client. Every {meta.industry.words.file} for them is priced with the tier their billed spend this year has reached. Only bills recorded on their {meta.industry.words.files} count, net of write-offs.</p>
      {canEdit && !draft && <Button variant="main" className="w-fit" onClick={() => setDraft({ name: '', note: '', tiers: [{ from: '0', pct: '0' }, { from: '', pct: '' }] })}><Plus className="size-4" aria-hidden="true" /> Add a client</Button>}
      {draft && (
        <Sheet title={draft.name || 'New client terms'}>
          <form className="grid gap-3" onSubmit={save}>
            <Field label="Client name" hint={`Spelled as on their ${meta.industry.words.files}.`}><input className={inputClass} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required /></Field>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-caption font-semibold">Tiers</legend>
              {draft.tiers.map((tier, i) => (
                <div key={i} className="flex items-center gap-2 text-small">
                  <span>From</span>
                  <input aria-label="Billed this year from" className={cn(inputClass, 'w-36')} inputMode="decimal" value={tier.from} onChange={(e) => setDraft({ ...draft, tiers: draft.tiers.map((t, j) => (j === i ? { ...t, from: e.target.value } : t)) })} />
                  <span>billed, discount</span>
                  <input aria-label="Discount percent" className={cn(inputClass, 'w-20')} inputMode="decimal" value={tier.pct} onChange={(e) => setDraft({ ...draft, tiers: draft.tiers.map((t, j) => (j === i ? { ...t, pct: e.target.value } : t)) })} />
                  <span>%</span>
                  <button type="button" aria-label="Remove tier" className="grid size-8 place-items-center rounded-full hover:bg-fg hover:text-canvas" onClick={() => setDraft({ ...draft, tiers: draft.tiers.filter((_, j) => j !== i) })}><X className="size-4" aria-hidden="true" /></button>
                </div>
              ))}
              <button type="button" className="inline-flex w-fit items-center gap-1 text-small font-semibold hover:underline" onClick={() => setDraft({ ...draft, tiers: [...draft.tiers, { from: '', pct: '' }] })}><Plus className="size-4" aria-hidden="true" /> Add a tier</button>
            </fieldset>
            <Field label="Note"><input className={inputClass} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} placeholder="Panel agreement 2027" /></Field>
            <div className="flex gap-2"><Button type="submit" variant="main" busy={actions.busy === 'save'}>Save</Button><Button onClick={() => setDraft(null)}>Cancel</Button></div>
          </form>
        </Sheet>
      )}
      {!data.length && !draft ? <Empty title="No client terms yet.">Add a client to give them volume tiers.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2">
          {data.map((client) => {
            const top = client.tiers[client.tiers.length - 1]?.from || 1;
            return (
              <Sheet key={client.key} title={client.name} aside={client.discount ? <Tag strong>{`${client.discount}% now`}</Tag> : undefined}>
                <p className="text-[1.6rem] font-bold tabular-nums">{money(client.spend, cur)} <span className="text-small font-semibold text-muted">billed this year, {client.files} {client.files === 1 ? meta.industry.words.file : meta.industry.words.files}</span></p>
                <div className="relative mt-3 h-2 rounded-full bg-line">
                  <div className="h-full rounded-full bg-fg" style={{ width: `${Math.min(100, (client.spend / top) * 100)}%` }} />
                  {client.tiers.map((tier) => <span key={tier.from} className="absolute -top-1 h-4 w-0.5 bg-fg" style={{ left: `${Math.min(100, (tier.from / top) * 100)}%` }} title={`${tier.pct}% from ${money(tier.from, cur)}`} />)}
                </div>
                <p className="mt-2 text-caption text-muted">{client.next ? `${money(client.toNext, cur)} to the ${client.next.pct}% tier` : 'Top tier reached'}{client.note ? `. ${client.note}` : ''}</p>
                <p className="mt-1 flex flex-wrap gap-1.5">{client.tiers.map((tier) => <Tag key={tier.from}>{`${tier.pct}% from ${money(tier.from, cur)}`}</Tag>)}</p>
                {canEdit && (
                  <div className="mt-3 flex gap-2">
                    <Button onClick={() => setDraft({ name: client.name, note: client.note, tiers: client.tiers.map((t) => ({ from: String(t.from), pct: String(t.pct) })) })}>Change</Button>
                    {client.id && <Button onClick={() => void actions.run('del', async () => { await api(`/commercial/clients/${client.id}`, { method: 'DELETE' }); await reload(); }, 'Removed.')}>Remove</Button>}
                  </div>
                )}
              </Sheet>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---- Walls ----
function WallsTab() {
  const { meta } = useOutletContext<ShellContext>();
  const { data, error, reload } = useLoad(() => api<Wall[]>('/walls'));
  const { data: people } = useLoad(() => api<{ id: string; name: string; title: string }[]>('/walls/people'));
  const actions = useActions();
  const [draft, setDraft] = useState<{ id?: string; clientName: string; reason: string; members: string[] } | null>(null);
  const [filter, setFilter] = useState('');
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    void actions.run('save', async () => {
      const payload = { clientName: draft.clientName, reason: draft.reason, members: draft.members };
      await (draft.id ? api(`/walls/${draft.id}`, { method: 'PUT', body: payload }) : api('/walls', { body: payload }));
      setDraft(null);
      await reload();
    }, 'Saved. It applies straight away, everywhere.');
  };
  const legal = meta.industry.id === 'legal';
  return (
    <div className="grid gap-4">
      {actions.messages}
      <p className="max-w-prose text-small text-muted">
        A wall hides a client's {meta.industry.words.files} from everyone outside it, whatever their user type: on the desk, in search, reports, exports and the API.
        {legal ? ' Use it where the firm acts against a former client, or a lateral hire brings a conflict.' : ''} Owners are not exempt: add yourself if you need to see them. Every change is in the audit trail.
      </p>
      {!draft && <Button variant="main" className="w-fit" onClick={() => setDraft({ clientName: '', reason: '', members: [] })}><Plus className="size-4" aria-hidden="true" /> Put up a wall</Button>}
      {draft && (
        <Sheet title={draft.id ? `Wall around ${draft.clientName}` : 'New wall'}>
          <form className="grid gap-3" onSubmit={save}>
            <Field label="Client" hint={`Every ${meta.industry.words.file} with this client, now and later, is behind the wall.`}>
              <input className={inputClass} value={draft.clientName} disabled={Boolean(draft.id)} onChange={(e) => setDraft({ ...draft, clientName: e.target.value })} required />
            </Field>
            <Field label="Why"><input className={inputClass} value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} placeholder="Acting against a former client of a partner" /></Field>
            <fieldset>
              <legend className="mb-1 text-caption font-semibold">Inside the wall ({draft.members.length})</legend>
              <input aria-label="Find a person" className={cn(inputClass, 'mb-2')} placeholder="Find a person" value={filter} onChange={(e) => setFilter(e.target.value)} />
              <div className="grid max-h-64 gap-1 overflow-y-auto sm:grid-cols-2">
                {(people ?? []).filter((p) => p.name.toLowerCase().includes(filter.toLowerCase())).map((person) => (
                  <label key={person.id} className="flex items-center gap-2 rounded-md px-2 py-1 text-small hover:bg-fg/5">
                    <input type="checkbox" checked={draft.members.includes(person.id)} onChange={(e) => setDraft({ ...draft, members: e.target.checked ? [...draft.members, person.id] : draft.members.filter((id) => id !== person.id) })} />
                    {person.name}{person.title ? <span className="text-caption text-muted">{person.title}</span> : null}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="flex gap-2"><Button type="submit" variant="main" busy={actions.busy === 'save'}>Save</Button><Button onClick={() => setDraft(null)}>Cancel</Button></div>
          </form>
        </Sheet>
      )}
      {!data.length && !draft ? <Empty title="No walls.">Every file is seen according to each person's user type.</Empty> : (
        <div className="grid gap-3 md:grid-cols-2">
          {data.map((wall) => (
            <Sheet key={wall.id} title={wall.clientName} aside={<Tag>{`${wall.files} ${wall.files === 1 ? meta.industry.words.file : meta.industry.words.files}`}</Tag>}>
              {wall.reason && <p className="text-small">{wall.reason}</p>}
              <p className="mt-2 flex flex-wrap gap-1.5">{wall.members.map((m) => <Tag key={m.id}>{m.name}</Tag>)}</p>
              <p className="mt-2 text-caption text-muted">Put up by {wall.createdBy}</p>
              <div className="mt-3 flex gap-2">
                <Button onClick={() => setDraft({ id: wall.id, clientName: wall.clientName, reason: wall.reason, members: wall.members.map((m) => m.id) })}>Change</Button>
                <Button onClick={() => void actions.run('del', async () => { await api(`/walls/${wall.id}`, { method: 'DELETE' }); await reload(); }, 'Wall taken down.')}><Trash2 className="size-4" aria-hidden="true" /> Take down</Button>
              </div>
            </Sheet>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Rate card and guardrails ----
function RatesTab({ industry }: { industry: string }) {
  const { data, error, reload } = useLoad(() => api<CommercialSettings>('/commercial/settings'));
  const [draft, setDraft] = useState<CommercialSettings | null>(null);
  const actions = useActions();
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const s = draft ?? data;
  const set = (patch: Partial<CommercialSettings>) => setDraft({ ...s, ...patch });
  const setRole = (i: number, patch: Partial<RateRole>) => set({ rateCard: s.rateCard.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const save = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('save', async () => { await api('/commercial/settings', { method: 'PUT', body: s }); setDraft(null); await reload(); }, 'Saved. New offers use these straight away.');
  };
  const n = (key: keyof CommercialSettings, label: string, hint?: string) => (
    <Field label={label} hint={hint}><input className={inputClass} inputMode="decimal" value={String(s[key])} onChange={(e) => set({ [key]: num(e.target.value) } as Partial<CommercialSettings>)} /></Field>
  );
  return (
    <form className="grid max-w-4xl gap-4" onSubmit={save}>
      {actions.messages}
      <Sheet title="General">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Currency" hint="Shown before every amount, such as N$ or USD"><input className={inputClass} value={s.currency} maxLength={6} onChange={(e) => set({ currency: e.target.value })} /></Field>
          {n('validDays', 'Offers are valid for (days)')}
        </div>
      </Sheet>
      {industry === 'legal' && (
        <Sheet title="Rate card">
          <p className="mb-3 text-small text-muted">Hourly rates the client is charged, and what an hour costs the firm. The cost is never shown to clients; it gives the margin.</p>
          <div className="grid gap-2">
            {s.rateCard.map((role, i) => (
              <div key={i} className="grid grid-cols-[1fr_8rem_8rem_auto] items-end gap-2">
                <Field label={i ? '' : 'Role'}><input aria-label="Role" className={inputClass} value={role.label} onChange={(e) => setRole(i, { label: e.target.value, key: role.key || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40) })} /></Field>
                <Field label={i ? '' : 'Rate an hour'}><input aria-label={`${role.label} rate`} className={inputClass} inputMode="decimal" value={role.rate} onChange={(e) => setRole(i, { rate: num(e.target.value) })} /></Field>
                <Field label={i ? '' : 'Cost an hour'}><input aria-label={`${role.label} cost`} className={inputClass} inputMode="decimal" value={role.cost} onChange={(e) => setRole(i, { cost: num(e.target.value) })} /></Field>
                <button type="button" aria-label={`Remove ${role.label}`} className="mb-0.5 grid size-10 place-items-center rounded-full hover:bg-fg hover:text-canvas" onClick={() => set({ rateCard: s.rateCard.filter((_, j) => j !== i) })}><X className="size-4" aria-hidden="true" /></button>
              </div>
            ))}
            <button type="button" className="inline-flex w-fit items-center gap-1 text-small font-semibold hover:underline" onClick={() => set({ rateCard: [...s.rateCard, { key: `role_${s.rateCard.length + 1}`, label: 'New role', rate: 0, cost: 0 }] })}><Plus className="size-4" aria-hidden="true" /> Add a role</button>
          </div>
        </Sheet>
      )}
      <Sheet title="Guardrails">
        <p className="mb-3 text-small text-muted">An offer outside these goes to someone allowed to approve offers before the client sees it. Nobody approves their own.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          {industry === 'legal' && n('marginFloor', 'Margin floor (%)')}
          {industry === 'lending' && n('minRate', 'Minimum interest rate (%)')}
          {(industry === 'lending' || industry === 'property') && n('maxIncomeShare', 'Most of monthly income (%)', industry === 'lending' ? 'For the instalment' : 'For the rent')}
          {industry === 'property' && n('maxRentDiscount', 'Most discount on advertised rent (%)')}
          {industry === 'customs' && n('minAgencyFee', 'Minimum agency fee')}
          {(industry === 'insurance' || industry === 'hiring') && <p className="text-small sm:col-span-3">{industry === 'insurance' ? "Settlements are checked against the maker's approval limit, set on each user type." : 'Offers are checked against the top of the band entered on each offer.'}</p>}
        </div>
      </Sheet>
      <div><Button type="submit" variant="main" busy={actions.busy === 'save'} disabled={!draft}>Save</Button></div>
    </form>
  );
}
