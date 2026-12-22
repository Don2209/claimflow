import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, LogIn } from 'lucide-react';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, type Invoice, type LimitUse, type Plan, type SupportGrant, type Usage } from '../api';
import { Empty, Tabs, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, formatDate, formatTime, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Health = { level: 'ok' | 'attention' | 'critical' | 'suspended'; reasons: { level: 'attention' | 'critical'; text: string }[] };
type Client = {
  id: string; name: string; code: string; industry: string; status: string; createdAt: string; trialEndsAt: string | null; billingEmail: string; billingNote: string;
  plan: { id: string; name: string; price: number; internal: boolean }; usage: Usage; limits: LimitUse[]; health: Health; lastActivity: string | null; support: SupportGrant | null;
};
type ClientDetail = Client & {
  history: Usage[]; invoices: Invoice[]; errors: { at: string; route: string; message: string }[];
  owners: { name: string; email: string; lastLoginAt: string | null }[]; supportLog: { at: string; actor: string; action: string; detail: string }[];
};
type Revenue = { currency: string; mrr: number; paying: number; trials: number; trialValue: number; outstanding: number; outstandingCount: number; overdue: number; overdueCount: number; months: { period: string; billed: number; paid: number }[] };
type Overview = {
  revenue: Revenue;
  totals: { clients: number; active: number; suspended: number; users: number; activeUsers: number; files: number; documents: number; aiCalls: number; aiCost: number; storageBytes: number; vendors: number; errors: number };
  health: { ok: number; attention: number; critical: number };
  alerts: { clientId: string; client: string; level: 'attention' | 'critical'; text: string }[];
  days: { day: string; files: number; documents: number }[];
  top: { id: string; name: string; documents: number; files: number; aiCost: number }[];
};

export const cash = (n: number, currency = '') => `${currency ? `${currency} ` : ''}${n.toLocaleString('en', { maximumFractionDigits: n % 1 ? 2 : 0 })}`;
const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(0)} MB` : `${Math.round(n / 1e3)} KB`);
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** The platform behind every client, for the people who run ClaimsFlow. Counts and health only: never a client's files. */
export function Platform() {
  const { user } = useOutletContext<ShellContext>();
  const [tab, setTab] = useState<'overview' | 'clients' | 'invoices' | 'plans' | 'vendors' | 'errors' | 'settings'>('overview');
  if (!user.platformAdmin || user.support) return <Empty title="Not here">Only the people who run ClaimsFlow see the platform.</Empty>;
  return (
    <>
      <PageTitle title="Platform" />
      <Tabs value={tab} onChange={setTab} label="Platform" options={[['overview', 'Overview'], ['clients', 'Clients'], ['invoices', 'Invoices'], ['plans', 'Plans'], ['vendors', 'Vendors'], ['errors', 'Errors'], ['settings', 'Settings']]} />
      {tab === 'overview' && <OverviewTab />}
      {tab === 'clients' && <ClientsTab />}
      {tab === 'invoices' && <InvoicesTab />}
      {tab === 'plans' && <PlansTab />}
      {tab === 'vendors' && <VendorsTab />}
      {tab === 'errors' && <ErrorsTab />}
      {tab === 'settings' && <SettingsTab />}
    </>
  );
}

export function Stat({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: 'bad' }) {
  return (
    <div className="min-w-0 rounded-sm bg-paper p-4 text-paper-ink shadow-outline">
      <p className="text-caption text-muted">{label}</p>
      <p className={cn('mt-1 truncate whitespace-nowrap text-[clamp(1.35rem,1rem+0.9vw,2rem)] font-bold leading-none tabular-nums', tone === 'bad' && 'text-danger')}>{value}</p>
      {note && <p className="mt-1.5 text-caption text-muted">{note}</p>}
    </div>
  );
}

export function HealthDot({ level }: { level: Health['level'] }) {
  const label = { ok: 'Healthy', attention: 'Needs a look', critical: 'Needs action', suspended: 'Suspended' }[level];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-caption font-semibold">
      {/* The theme has two colours, so the mark's shape tells the levels apart: a ring, a dot, a ringed dot, a dash. */}
      <span className={cn('inline-block shrink-0 border-fg', level === 'ok' && 'size-2.5 rounded-full border-[1.5px]', level === 'attention' && 'size-2.5 rounded-full border bg-fg', level === 'critical' && 'size-2.5 rounded-full border bg-fg ring-2 ring-fg ring-offset-1 ring-offset-paper', level === 'suspended' && 'h-0.5 w-3 bg-fg')} aria-hidden="true" />
      {label}
    </span>
  );
}

/** One bar per day. Hover or focus a bar for its count. */
function DayBars({ days, pick, label }: { days: Overview['days']; pick: (d: Overview['days'][number]) => number; label: string }) {
  const max = Math.max(1, ...days.map(pick));
  const total = days.reduce((sum, d) => sum + pick(d), 0);
  return (
    <figure>
      <figcaption className="mb-2 flex items-baseline justify-between text-caption text-muted"><span>{label}, last 30 days</span><span className="tabular-nums font-semibold text-fg">{total.toLocaleString('en')}</span></figcaption>
      <div className="flex h-28 items-end gap-[3px]" role="img" aria-label={`${label}: ${total} in 30 days`}>
        {days.map((d) => (
          <span key={d.day} title={`${formatDate(d.day)}: ${pick(d)}`} className="group relative flex h-full flex-1 items-end">
            <span className="w-full rounded-t-[3px] bg-fg/80 transition-colors group-hover:bg-accent" style={{ height: `${Math.max(pick(d) ? 4 : 1, (pick(d) / max) * 100)}%`, opacity: pick(d) ? 1 : 0.25 }} />
          </span>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[0.7rem] text-muted"><span>{formatDate(days[0]?.day)}</span><span>Today</span></div>
    </figure>
  );
}

function OverviewTab() {
  const { data, error } = useLoad(() => api<Overview>('/platform/overview'));
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const { revenue: r, totals: t } = data;
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Monthly recurring revenue" value={cash(r.mrr, r.currency)} note={`${r.paying} paying, ${r.trials} in trial worth ${cash(r.trialValue)}`} />
        <Stat label="Outstanding" value={cash(r.outstanding, r.currency)} note={`${r.outstandingCount} invoice${r.outstandingCount === 1 ? '' : 's'}`} />
        <Stat label="Overdue" value={cash(r.overdue, r.currency)} tone={r.overdue ? 'bad' : undefined} note={`${r.overdueCount} invoice${r.overdueCount === 1 ? '' : 's'}`} />
        <Stat label="Clients" value={t.clients} note={`${t.active} active${t.suspended ? `, ${t.suspended} suspended` : ''}`} />
        <Stat label="People" value={t.users.toLocaleString('en')} note={`${t.activeUsers} signed in this week`} />
        <Stat label="Documents this month" value={t.documents.toLocaleString('en')} note={`${t.files.toLocaleString('en')} new files`} />
        <Stat label="AI this month" value={cash(t.aiCost, r.currency)} note={`${t.aiCalls.toLocaleString('en')} calls`} />
        <Stat label="Server errors today" value={t.errors} tone={t.errors ? 'bad' : undefined} note={`${t.vendors} vendors, ${bytes(t.storageBytes)} stored`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
        <Sheet title="Across every client">
          <div className="grid gap-6 sm:grid-cols-2">
            <DayBars days={data.days} pick={(d) => d.documents} label="Documents" />
            <DayBars days={data.days} pick={(d) => d.files} label="New files" />
          </div>
          {r.months.length > 0 && (
            <div className="mt-6">
              <p className="mb-2 text-caption text-muted">Billed and paid by month</p>
              <div className="grid gap-1.5">
                {r.months.map((m) => {
                  const max = Math.max(...r.months.map((x) => x.billed), 1);
                  return (
                    <div key={m.period} className="grid grid-cols-[4.5rem_1fr_7rem] items-center gap-3 text-caption">
                      <span className="tabular-nums text-muted">{m.period}</span>
                      <span className="relative h-3 rounded-full bg-fg/10">
                        <span className="absolute inset-y-0 left-0 rounded-full bg-fg/30" style={{ width: `${(m.billed / max) * 100}%` }} />
                        <span className="absolute inset-y-0 left-0 rounded-full bg-fg" style={{ width: `${(m.paid / max) * 100}%` }} />
                      </span>
                      <span className="text-right tabular-nums">{cash(m.paid)} of {cash(m.billed)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Sheet>
        <Sheet title="Health" aside={<span className="text-caption text-muted">{data.health.ok} healthy</span>}>
          <div className="mb-3 grid grid-cols-3 gap-2 text-center">
            <HealthCount n={data.health.ok} level="ok" />
            <HealthCount n={data.health.attention} level="attention" />
            <HealthCount n={data.health.critical} level="critical" />
          </div>
          {!data.alerts.length ? <p className="text-small text-muted">Nothing needs you. Every client is running smoothly.</p> : (
            <ul className="grid max-h-80 gap-2 overflow-y-auto">
              {data.alerts.map((a, i) => (
                <li key={i} className="rounded-md border border-line px-3 py-2 text-small">
                  <Link to={`/platform/clients/${a.clientId}`} className="font-semibold hover:underline">{a.client}</Link>
                  <span className="mt-0.5 flex items-start gap-1.5 text-caption"><HealthDot level={a.level} /><span className="text-muted">{a.text}</span></span>
                </li>
              ))}
            </ul>
          )}
        </Sheet>
      </div>
      <Sheet title="Busiest this month">
        {!data.top.length ? <p className="text-small text-muted">No clients yet.</p> : (
          <ul className="grid gap-2">
            {data.top.map((c) => {
              const max = Math.max(1, data.top[0].documents);
              return (
                <li key={c.id} className="grid grid-cols-[minmax(8rem,14rem)_1fr_auto] items-center gap-3 text-small">
                  <Link to={`/platform/clients/${c.id}`} className="truncate font-semibold hover:underline">{c.name}</Link>
                  <span className="h-2.5 rounded-full bg-fg/10"><span className="block h-full rounded-full bg-fg" style={{ width: `${(c.documents / max) * 100}%` }} /></span>
                  <span className="tabular-nums text-caption text-muted">{c.documents.toLocaleString('en')} documents · {c.files} files · AI {cash(c.aiCost)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Sheet>
    </div>
  );
}

function HealthCount({ n, level }: { n: number; level: Health['level'] }) {
  return <div className="rounded-md border border-line py-2"><p className="text-[1.5rem] font-bold leading-none tabular-nums">{n}</p><div className="mt-1"><HealthDot level={level} /></div></div>;
}

function LimitBars({ limits }: { limits: LimitUse[] }) {
  if (!limits.length) return <p className="text-caption text-muted">No limits on this plan.</p>;
  return (
    <div className="grid gap-2">
      {limits.map((l) => (
        <div key={l.key}>
          <div className={cn('flex justify-between text-caption', l.share >= 0.85 && 'font-bold')}><span>{l.label}{l.share >= 1 ? ', over the plan' : ''}</span><span className="tabular-nums">{l.used.toLocaleString('en')} of {l.limit.toLocaleString('en')}</span></div>
          <div className="mt-1 h-2 rounded-full bg-fg/10">
            <div className={cn('h-full rounded-full bg-fg', l.share < 0.85 && 'opacity-70')} style={{ width: `${Math.min(100, l.share * 100)}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
export { LimitBars };

function ClientsTab() {
  const { data, error } = useLoad(() => api<Client[]>('/platform/clients'));
  const [filter, setFilter] = useState<'all' | 'attention' | 'trial' | 'suspended'>('all');
  const [query, setQuery] = useState('');
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const shown = data.filter((c) => {
    if (query && !`${c.name} ${c.code} ${c.industry}`.toLowerCase().includes(query.toLowerCase())) return false;
    if (filter === 'attention') return c.health.level === 'attention' || c.health.level === 'critical';
    if (filter === 'trial') return Boolean(c.trialEndsAt && c.trialEndsAt > new Date().toISOString());
    if (filter === 'suspended') return c.status === 'suspended';
    return true;
  });
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input className={cn(inputClass, 'max-w-xs')} placeholder="Find a client" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a client" />
        <Tabs value={filter} onChange={setFilter} label="Show" options={[['all', `All ${data.length}`], ['attention', 'Needs a look'], ['trial', 'In trial'], ['suspended', 'Suspended']]} />
        <Link to="/organisations" className="ml-auto text-small font-semibold underline">Add a client</Link>
      </div>
      <div className="overflow-x-auto rounded-md border border-line bg-surface">
        <table className="w-full min-w-[860px] text-left text-small">
          <thead className="border-b border-line text-caption text-muted">
            <tr><th className="px-4 py-2.5 font-semibold">Client</th><th className="px-4 py-2.5 font-semibold">Health</th><th className="px-4 py-2.5 font-semibold">Plan</th><th className="px-4 py-2.5 font-semibold">People</th><th className="px-4 py-2.5 font-semibold">This month</th><th className="px-4 py-2.5 font-semibold">Last activity</th></tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} className="border-b border-line last:border-0 hover:bg-fg/[0.03]">
                <td className="px-4 py-3">
                  <Link to={`/platform/clients/${c.id}`} className="font-semibold hover:underline">{c.name}</Link> <Tag>{c.code}</Tag>
                  <span className="block text-caption text-muted">{c.industry}{c.support ? ' · support allowed' : ''}</span>
                </td>
                <td className="px-4 py-3"><HealthDot level={c.health.level} />{c.health.reasons[0] && <span className="block max-w-[16rem] truncate text-caption text-muted" title={c.health.reasons.map((r) => r.text).join('\n')}>{c.health.reasons[0].text}</span>}</td>
                <td className="px-4 py-3">{c.plan.name}{!c.plan.internal && <span className="block text-caption text-muted">{cash(c.plan.price)} a month{c.trialEndsAt && c.trialEndsAt > new Date().toISOString() ? `, trial to ${formatDate(c.trialEndsAt)}` : ''}</span>}</td>
                <td className="px-4 py-3 tabular-nums">{c.usage.users}<span className="block text-caption text-muted">{c.usage.activeUsers} this week</span></td>
                <td className="px-4 py-3 tabular-nums">{c.usage.documents.toLocaleString('en')} documents<span className="block text-caption text-muted">{c.usage.files} files · AI {cash(c.usage.aiCost)}</span></td>
                <td className="px-4 py-3 text-caption text-muted">{c.lastActivity ? formatTime(c.lastActivity) : 'Never'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <p className="px-4 py-6 text-small text-muted">No clients match.</p>}
      </div>
    </>
  );
}

/** One client: health, usage over six months, limits, plan and trial, invoices, support. */
export function PlatformClient() {
  const { id } = useParams();
  const { user } = useOutletContext<ShellContext>();
  const navigate = useNavigate();
  const { data, error, reload } = useLoad(() => api<ClientDetail>(`/platform/clients/${id}`), [id]);
  const planList = useLoad(() => api<{ plans: Plan[]; currency: string }>('/platform/plans'));
  const actions = useActions();
  const [edit, setEdit] = useState<{ planId: string; trialEndsAt: string; billingEmail: string; billingNote: string } | null>(null);
  const [period, setPeriod] = useState(thisMonth());
  if (!user.platformAdmin || user.support) return <Empty title="Not here">Only the people who run ClaimsFlow see the platform.</Empty>;
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const form = edit ?? { planId: data.plan.id, trialEndsAt: data.trialEndsAt?.slice(0, 10) ?? '', billingEmail: data.billingEmail, billingNote: data.billingNote };
  const currencyCode = planList.data?.currency ?? '';
  const save = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('save', async () => {
      await api(`/platform/clients/${data.id}`, { method: 'PATCH', body: { ...form, trialEndsAt: form.trialEndsAt || null } });
      setEdit(null);
      await reload();
    }, 'Saved.');
  };
  const setStatus = (status: 'active' | 'suspended') => {
    if (status === 'suspended' && !window.confirm(`Suspend ${data.name}? Nobody there can sign in until you reactivate it.`)) return;
    void actions.run('status', async () => { await api(`/platform/clients/${data.id}`, { method: 'PATCH', body: { status } }); await reload(); }, status === 'active' ? 'Reactivated.' : 'Suspended.');
  };
  const enter = () => void actions.run('enter', async () => {
    await api(`/platform/clients/${data.id}/support/enter`, { method: 'POST' });
    navigate('/');
    window.location.reload();
  });
  const invoice = () => void actions.run('invoice', async () => { await api(`/platform/clients/${data.id}/invoices`, { body: { period } }); await reload(); }, `Invoice for ${period} ready.`);
  const mark = (inv: Invoice, what: 'paid' | 'void') => {
    if (what === 'void' && !window.confirm(`Void ${inv.number}? It stays on record but is no longer owed.`)) return;
    void actions.run(inv.id, async () => { await api(`/platform/invoices/${inv.id}/${what}`, { method: 'POST' }); await reload(); });
  };
  const maxDocs = Math.max(1, ...data.history.map((h) => h.documents));

  return (
    <>
      <Link to="/platform" className="mb-3 inline-flex items-center gap-1 text-small font-semibold hover:underline"><ArrowLeft className="size-4" aria-hidden="true" /> Platform</Link>
      <PageTitle title={data.name}>
        <HealthDot level={data.health.level} />
        {data.support
          ? <Button variant="main" busy={actions.busy === 'enter'} onClick={enter}><LogIn className="size-4" aria-hidden="true" /> Enter as support</Button>
          : <span className="text-caption text-muted">Support not allowed by the client</span>}
      </PageTitle>
      {actions.messages}
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="grid min-w-0 content-start gap-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="People" value={data.usage.users} note={`${data.usage.activeUsers} this week`} />
            <Stat label="Documents this month" value={data.usage.documents.toLocaleString('en')} note={`${data.usage.failed} could not be read`} />
            <Stat label="AI this month" value={cash(data.usage.aiCost, currencyCode)} note={`${data.usage.aiCalls} calls`} />
            <Stat label="Stored" value={bytes(data.usage.storageBytes)} note={`${data.usage.emails} emails, ${data.usage.apiCalls} API calls`} />
          </div>
          <Sheet title="What needs a look">
            {!data.health.reasons.length ? <p className="text-small text-muted">Nothing. {data.name} is running smoothly.</p> : (
              <ul className="grid gap-1.5">{data.health.reasons.map((r, i) => <li key={i} className="flex items-start gap-2 text-small"><HealthDot level={r.level} /><span>{r.text}</span></li>)}</ul>
            )}
          </Sheet>
          <Sheet title="Six months">
            <div className="grid grid-cols-6 items-end gap-3">
              {data.history.map((h) => (
                <div key={h.period} className="text-center">
                  <div className="flex h-32 items-end justify-center"><div className="w-full max-w-[3rem] rounded-t-md bg-fg" style={{ height: `${Math.max(2, (h.documents / maxDocs) * 100)}%` }} title={`${h.documents} documents`} /></div>
                  <p className="mt-1 text-caption font-semibold tabular-nums">{h.documents.toLocaleString('en')}</p>
                  <p className="text-[0.7rem] text-muted">{h.period}</p>
                </div>
              ))}
            </div>
            <p className="mt-2 text-caption text-muted">Documents received each month.</p>
          </Sheet>
          <Sheet title="Invoices" aside={!data.plan.internal && (
            <span className="flex items-center gap-2">
              <input type="month" className={cn(inputClass, 'w-40')} value={period} max={thisMonth()} onChange={(e) => setPeriod(e.target.value)} aria-label="Month to invoice" />
              <Button className="whitespace-nowrap" busy={actions.busy === 'invoice'} onClick={invoice}>Make invoice</Button>
            </span>
          )}>
            <InvoiceTable invoices={data.invoices} busy={actions.busy} onMark={mark} />
          </Sheet>
          {data.errors.length > 0 && (
            <Sheet title="Recent errors">
              <ul className="grid gap-1.5 text-caption">{data.errors.map((e, i) => <li key={i}><span className="text-muted">{formatTime(e.at)} · {e.route}</span><span className="block font-mono">{e.message}</span></li>)}</ul>
            </Sheet>
          )}
        </div>
        <div className="grid content-start gap-4">
          <Sheet title="Plan and limits">
            <LimitBars limits={data.limits} />
            <form className="mt-4 grid gap-3 border-t border-line pt-4" onSubmit={save}>
              <Field label="Plan">
                <select className={inputClass} value={form.planId} onChange={(e) => setEdit({ ...form, planId: e.target.value })}>
                  {planList.data?.plans.map((p) => <option key={p.id} value={p.id}>{p.name}{p.internal ? '' : ` · ${cash(p.price)} a month`}{p.active ? '' : ' (retired)'}</option>)}
                </select>
              </Field>
              <Field label="Trial ends" hint="Leave empty for no trial. A month spent wholly in the trial is not invoiced.">
                <input type="date" className={inputClass} value={form.trialEndsAt} onChange={(e) => setEdit({ ...form, trialEndsAt: e.target.value })} />
              </Field>
              <Field label="Billing email" hint="Invoices go here. Empty sends them to the Owner.">
                <input type="email" className={inputClass} value={form.billingEmail} onChange={(e) => setEdit({ ...form, billingEmail: e.target.value })} />
              </Field>
              <Field label="Note for us"><textarea className={inputClass} rows={2} value={form.billingNote} onChange={(e) => setEdit({ ...form, billingNote: e.target.value })} /></Field>
              <Button type="submit" variant="main" busy={actions.busy === 'save'} disabled={!edit}>Save</Button>
            </form>
          </Sheet>
          <Sheet title="Owners">
            <ul className="grid gap-2 text-small">
              {data.owners.map((o) => <li key={o.email}><span className="font-semibold">{o.name}</span><span className="block text-caption text-muted">{o.email} · {o.lastLoginAt ? `signed in ${formatTime(o.lastLoginAt)}` : 'never signed in'}</span></li>)}
            </ul>
          </Sheet>
          <Sheet title="Support">
            {data.support
              ? <p className="text-small">{data.support.grantedBy} allowed support <strong>{data.support.level === 'full' ? 'to look and act' : 'to look only'}</strong> until {formatTime(data.support.expiresAt)}.{data.support.reason && <span className="block text-caption text-muted">“{data.support.reason}”</span>}</p>
              : <p className="text-small text-muted">To look inside, ask an Owner to allow it under Settings, Support access. Every step is written to their audit trail.</p>}
            {data.supportLog.length > 0 && (
              <ul className="mt-3 grid max-h-56 gap-1.5 overflow-y-auto border-t border-line pt-3 text-caption">
                {data.supportLog.map((l, i) => <li key={i}><span className="text-muted">{formatTime(l.at)}</span> {l.actor}: {l.action}{l.detail ? `, ${l.detail}` : ''}</li>)}
              </ul>
            )}
          </Sheet>
          <Sheet title="Account">
            <p className="mb-3 text-caption text-muted">Client since {formatDate(data.createdAt)} · code {data.code} · {data.industry}</p>
            {data.status === 'active'
              ? <Button variant="danger" busy={actions.busy === 'status'} onClick={() => setStatus('suspended')}>Suspend</Button>
              : <Button busy={actions.busy === 'status'} onClick={() => setStatus('active')}>Reactivate</Button>}
          </Sheet>
        </div>
      </div>
    </>
  );
}

export function InvoiceTable({ invoices, busy, onMark, showClient }: { invoices: Invoice[]; busy?: string; onMark?: (inv: Invoice, what: 'paid' | 'void') => void; showClient?: boolean }) {
  const [open, setOpen] = useState('');
  if (!invoices.length) return <p className="text-small text-muted">No invoices yet.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-small">
        <thead className="border-b border-line text-caption text-muted">
          <tr><th className="py-2 pr-3 font-semibold">Invoice</th>{showClient && <th className="py-2 pr-3 font-semibold">Client</th>}<th className="py-2 pr-3 font-semibold">Month</th><th className="py-2 pr-3 text-right font-semibold">Total</th><th className="py-2 pr-3 font-semibold">Status</th><th className="py-2" /></tr>
        </thead>
        <tbody>
          {invoices.map((inv) => (
            <Fragment key={inv.id}>
              <tr className="border-b border-line last:border-0">
                <td className="py-2.5 pr-3"><button type="button" className="font-semibold underline-offset-2 hover:underline" onClick={() => setOpen(open === inv.id ? '' : inv.id)} aria-expanded={open === inv.id}>{inv.number}</button><span className="block text-caption text-muted">Due {formatDate(inv.dueAt)}</span></td>
                {showClient && <td className="py-2.5 pr-3">{inv.orgName}</td>}
                <td className="py-2.5 pr-3 tabular-nums">{inv.period}</td>
                <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{cash(inv.total, inv.currency)}</td>
                <td className="py-2.5 pr-3"><Tag strong={inv.status === 'overdue'}>{{ draft: 'Draft', sent: 'Sent', overdue: 'Overdue', paid: 'Paid', void: 'Void' }[inv.status]}</Tag>{inv.paidAt && <span className="block text-caption text-muted">{formatDate(inv.paidAt)}</span>}</td>
                <td className="py-2.5 text-right">
                  {onMark && (inv.status === 'sent' || inv.status === 'overdue') && (
                    <span className="inline-flex gap-1.5">
                      <Button busy={busy === inv.id} onClick={() => onMark(inv, 'paid')}>Paid</Button>
                      <Button variant="danger" disabled={busy === inv.id} onClick={() => onMark(inv, 'void')}>Void</Button>
                    </span>
                  )}
                </td>
              </tr>
              {open === inv.id && (
                <tr className="border-b border-line bg-fg/[0.03]">
                  <td colSpan={showClient ? 6 : 5} className="px-3 py-2">
                    <ul className="grid gap-1 text-caption">{inv.lines.map((l, i) => <li key={i} className="flex justify-between gap-3"><span>{l.label}{l.quantity > 1 ? ` · ${l.quantity.toLocaleString('en')} × ${l.unit}` : ''}</span><span className="tabular-nums">{cash(l.amount)}</span></li>)}</ul>
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InvoicesTab() {
  const { data, error, reload } = useLoad(() => api<Invoice[]>('/platform/invoices'));
  const actions = useActions();
  const [show, setShow] = useState<'open' | 'all'>('open');
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const mark = (inv: Invoice, what: 'paid' | 'void') => {
    if (what === 'void' && !window.confirm(`Void ${inv.number}?`)) return;
    void actions.run(inv.id, async () => { await api(`/platform/invoices/${inv.id}/${what}`, { method: 'POST' }); await reload(); });
  };
  const shown = show === 'open' ? data.filter((i) => i.status === 'sent' || i.status === 'overdue') : data;
  return (
    <>
      {actions.messages}
      <Tabs value={show} onChange={setShow} label="Show" options={[['open', `Owed (${data.filter((i) => i.status === 'sent' || i.status === 'overdue').length})`], ['all', 'All']]} />
      <Sheet>
        <InvoiceTable invoices={shown} busy={actions.busy} onMark={mark} showClient />
        <p className="mt-3 text-caption text-muted">Invoices go out by themselves on the first days of each month for the month before. Make one by hand from a client's page.</p>
      </Sheet>
    </>
  );
}

const blankPlan = { name: '', price: 0, trialDays: 14, active: true, limits: { users: 0, files: 0, documents: 0, storageGb: 0 }, overage: { file: 0, document: 0 } };
function PlansTab() {
  const { data, error, reload } = useLoad(() => api<{ plans: Plan[]; currency: string }>('/platform/plans'));
  const [form, setForm] = useState<(typeof blankPlan & { id?: string }) | null>(null);
  const actions = useActions();
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    const { id, ...body } = form;
    void actions.run('plan', async () => {
      await api(id ? `/platform/plans/${id}` : '/platform/plans', { method: id ? 'PUT' : 'POST', body });
      setForm(null);
      await reload();
    }, id ? 'Plan saved.' : 'Plan added.');
  };
  const n = (v: string) => Number(v) || 0;
  const limitText = (p: Plan) => [p.limits.users && `${p.limits.users} people`, p.limits.files && `${p.limits.files.toLocaleString('en')} files`, p.limits.documents && `${p.limits.documents.toLocaleString('en')} documents`, p.limits.storageGb && `${p.limits.storageGb} GB`].filter(Boolean).join(' · ') || 'No limits';
  return (
    <>
      {actions.messages}
      <div className="grid gap-4 lg:grid-cols-[1fr_24rem]">
        <div className="grid content-start gap-3 sm:grid-cols-2">
          {data.plans.map((p) => (
            <div key={p.id} className={cn('rounded-sm bg-paper p-5 text-paper-ink shadow-outline', !p.active && 'opacity-60')}>
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-[1.15rem] font-bold">{p.name}</h3>
                {p.internal ? <Tag>Internal</Tag> : !p.active ? <Tag>Retired</Tag> : null}
              </div>
              <p className="mt-2 text-[1.8rem] font-bold leading-none tabular-nums">{cash(p.price, data.currency)}<span className="text-caption font-normal text-muted"> a month</span></p>
              <p className="mt-3 text-caption">{limitText(p)}</p>
              <p className="mt-1 text-caption text-muted">{p.overage.file || p.overage.document ? `Beyond the limits: ${[p.overage.file && `${p.overage.file} a file`, p.overage.document && `${p.overage.document} a document`].filter(Boolean).join(', ')}` : 'No overage'} · {p.trialDays}-day trial</p>
              {!p.internal && <Button className="mt-4" onClick={() => setForm({ id: p.id, name: p.name, price: p.price, trialDays: p.trialDays, active: p.active, limits: { users: 0, files: 0, documents: 0, storageGb: 0, ...p.limits }, overage: { file: 0, document: 0, ...p.overage } })}>Change</Button>}
            </div>
          ))}
        </div>
        <Sheet title={form?.id ? `Change ${form.name}` : 'Add a plan'}>
          {!form ? <Button variant="main" onClick={() => setForm({ ...blankPlan })}>New plan</Button> : (
            <form className="grid gap-3" onSubmit={save}>
              <Field label="Name"><input className={inputClass} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={`Price a month (${data.currency})`}><input className={inputClass} inputMode="decimal" value={form.price} onChange={(e) => setForm({ ...form, price: n(e.target.value) })} /></Field>
                <Field label="Trial days"><input className={inputClass} inputMode="numeric" value={form.trialDays} onChange={(e) => setForm({ ...form, trialDays: n(e.target.value) })} /></Field>
              </div>
              <p className="text-caption font-semibold">Limits (0 for none)</p>
              <div className="grid grid-cols-2 gap-3">
                {(['users', 'files', 'documents', 'storageGb'] as const).map((k) => (
                  <Field key={k} label={{ users: 'People', files: 'Files a month', documents: 'Documents a month', storageGb: 'Storage GB' }[k]}>
                    <input className={inputClass} inputMode="numeric" value={form.limits[k]} onChange={(e) => setForm({ ...form, limits: { ...form.limits, [k]: n(e.target.value) } })} />
                  </Field>
                ))}
              </div>
              <p className="text-caption font-semibold">Beyond the limits</p>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Each extra file"><input className={inputClass} inputMode="decimal" value={form.overage.file} onChange={(e) => setForm({ ...form, overage: { ...form.overage, file: n(e.target.value) } })} /></Field>
                <Field label="Each extra document"><input className={inputClass} inputMode="decimal" value={form.overage.document} onChange={(e) => setForm({ ...form, overage: { ...form.overage, document: n(e.target.value) } })} /></Field>
              </div>
              <label className="flex items-center gap-2 text-small"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Offered to new clients</label>
              <div className="flex gap-2"><Button type="submit" variant="main" busy={actions.busy === 'plan'}>Save</Button><Button onClick={() => setForm(null)}>Cancel</Button></div>
            </form>
          )}
          <p className="mt-3 text-caption text-muted">People over the limit cannot be added. Files and documents are never refused: they are billed as overage.</p>
        </Sheet>
      </div>
    </>
  );
}

function VendorsTab() {
  const { data, error } = useLoad(() => api<{ id: string; name: string; email: string; clients: number; jobs: number; openJobs: number; rating: number | null; lastLoginAt: string | null; joined: boolean }[]>('/platform/vendors'));
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  if (!data.length) return <Empty title="No vendors yet">Clients add the outside firms they send work to. Each vendor has one account across every client.</Empty>;
  return (
    <div className="overflow-x-auto rounded-md border border-line bg-surface">
      <table className="w-full min-w-[640px] text-left text-small">
        <thead className="border-b border-line text-caption text-muted"><tr><th className="px-4 py-2.5 font-semibold">Vendor</th><th className="px-4 py-2.5 font-semibold">Clients</th><th className="px-4 py-2.5 font-semibold">Jobs</th><th className="px-4 py-2.5 font-semibold">Rating</th><th className="px-4 py-2.5 font-semibold">Last signed in</th></tr></thead>
        <tbody>
          {data.map((v) => (
            <tr key={v.id} className="border-b border-line last:border-0">
              <td className="px-4 py-3"><span className="font-semibold">{v.name}</span><span className="block text-caption text-muted">{v.email}{v.joined ? '' : ' · invited'}</span></td>
              <td className="px-4 py-3 tabular-nums">{v.clients}</td>
              <td className="px-4 py-3 tabular-nums">{v.jobs}<span className="block text-caption text-muted">{v.openJobs} open</span></td>
              <td className="px-4 py-3 tabular-nums">{v.rating ? `${v.rating} of 5` : '–'}</td>
              <td className="px-4 py-3 text-caption text-muted">{v.lastLoginAt ? formatTime(v.lastLoginAt) : 'Never'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ErrorsTab() {
  const { data, error } = useLoad(() => api<{ at: string; route: string; message: string; client: string | null }[]>('/platform/errors'));
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  if (!data.length) return <Empty title="No errors">Nothing has gone wrong on the server in the last 30 days.</Empty>;
  return (
    <Sheet>
      <ul className="grid gap-2">
        {data.map((e, i) => (
          <li key={i} className="border-b border-line pb-2 text-small last:border-0">
            <span className="text-caption text-muted">{formatTime(e.at)} · {e.client ?? 'No client'} · {e.route}</span>
            <span className="block break-words font-mono text-caption">{e.message}</span>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

function SettingsTab() {
  const { data, error, setData } = useLoad(() => api<{ currency: string; aiInputPerMillion: number; aiOutputPerMillion: number }>('/platform/settings'));
  const actions = useActions();
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const save = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('save', () => api('/platform/settings', { method: 'PUT', body: data }), 'Saved.');
  };
  return (
    <div className="max-w-xl">
      {actions.messages}
      <Sheet title="Billing and costs">
        <form className="grid gap-3" onSubmit={save}>
          <Field label="Currency" hint="Shown on plans and invoices, such as USD, NAD or ZAR."><input className={inputClass} value={data.currency} onChange={(e) => setData({ ...data, currency: e.target.value.toUpperCase() })} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="AI input, per million tokens"><input className={inputClass} inputMode="decimal" value={data.aiInputPerMillion} onChange={(e) => setData({ ...data, aiInputPerMillion: Number(e.target.value) || 0 })} /></Field>
            <Field label="AI output, per million tokens"><input className={inputClass} inputMode="decimal" value={data.aiOutputPerMillion} onChange={(e) => setData({ ...data, aiOutputPerMillion: Number(e.target.value) || 0 })} /></Field>
          </div>
          <p className="text-caption text-muted">What the AI costs you, so each client's AI cost shows beside what they pay.</p>
          <Button type="submit" variant="main" busy={actions.busy === 'save'}>Save</Button>
        </form>
      </Sheet>
    </div>
  );
}

