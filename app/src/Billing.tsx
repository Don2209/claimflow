import { useState, type FormEvent } from 'react';
import { LifeBuoy } from 'lucide-react';
import { api, type Invoice, type LimitUse, type Plan, type SupportGrant, type Usage } from './api';
import { cash, InvoiceTable, LimitBars } from './pages/Platform';
import { useActions } from './parts';
import { Button, Field, formatDate, formatTime, inputClass, Loading, Notice, Sheet, useLoad } from './ui';

const plural = (n: number, word: string) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

type Billing = {
  plan: Plan; usage: Usage; limits: LimitUse[]; trialEndsAt: string | null; billingEmail: string; currency: string; invoices: Invoice[]; plans: Plan[];
  support: SupportGrant | null; supportHours: number[]; isOwner: boolean;
};

/** The organisation's own plan, what it has used this month, its invoices, and whether ClaimsFlow support may come in. */
export function PlanAndBilling() {
  const { data, error, reload } = useLoad(() => api<Billing>('/billing'));
  const actions = useActions();
  const [email, setEmail] = useState<string | null>(null);
  const [request, setRequest] = useState({ planId: '', note: '' });
  if (error) return <Sheet title="Plan and billing"><Notice tone="danger">{error}</Notice></Sheet>;
  if (!data) return <Sheet title="Plan and billing"><Loading /></Sheet>;
  const inTrial = data.trialEndsAt && data.trialEndsAt > new Date().toISOString();
  const saveEmail = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('email', async () => { await api('/billing/email', { method: 'PUT', body: { email: email ?? data.billingEmail } }); setEmail(null); await reload(); }, 'Billing email saved.');
  };
  const ask = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('ask', async () => { await api('/billing/plan-request', { body: request }); setRequest({ planId: '', note: '' }); }, 'Sent. ClaimsFlow will be in touch to make the change.');
  };
  return (
    <>
      <Sheet title="Plan and billing" aside={<span className="text-caption text-muted">{data.usage.period}</span>}>
        {actions.messages}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[1.35rem] font-bold leading-tight">{data.plan.name}</p>
            <p className="text-small text-muted">{data.plan.internal ? 'No charge' : `${cash(data.plan.price, data.currency)} a month`}{inTrial ? `, free trial until ${formatDate(data.trialEndsAt)}` : ''}</p>
          </div>
          <p className="text-caption text-muted">{plural(data.usage.documents, 'document')} and {plural(data.usage.files, 'file')} this month · {plural(data.usage.aiCalls, 'AI read')}</p>
        </div>
        <div className="mt-4"><LimitBars limits={data.limits} /></div>
        {(data.plan.overage.file || data.plan.overage.document) && (
          <p className="mt-2 text-caption text-muted">Work beyond the limits is never refused. It is added to the month's invoice: {[data.plan.overage.file && `${cash(data.plan.overage.file, data.currency)} a file`, data.plan.overage.document && `${cash(data.plan.overage.document, data.currency)} a document`].filter(Boolean).join(', ')}.</p>
        )}

        <h3 className="mb-2 mt-5 text-small font-bold">Invoices</h3>
        <InvoiceTable invoices={data.invoices} />

        {data.isOwner && (
          <div className="mt-5 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
            <form className="grid content-start gap-2" onSubmit={saveEmail}>
              <Field label="Send invoices to" hint="Left empty, they go to the Owner.">
                <input type="email" className={inputClass} value={email ?? data.billingEmail} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Button type="submit" busy={actions.busy === 'email'} disabled={email === null}>Save</Button>
            </form>
            <form className="grid content-start gap-2" onSubmit={ask}>
              <Field label="Change plan">
                <select className={inputClass} required value={request.planId} onChange={(e) => setRequest({ ...request, planId: e.target.value })}>
                  <option value="">Choose a plan</option>
                  {data.plans.filter((p) => p.id !== data.plan.id).map((p) => <option key={p.id} value={p.id}>{p.name} · {cash(p.price, data.currency)} a month</option>)}
                </select>
              </Field>
              <input className={inputClass} placeholder="Anything we should know (optional)" value={request.note} onChange={(e) => setRequest({ ...request, note: e.target.value })} aria-label="Note" />
              <Button type="submit" busy={actions.busy === 'ask'} disabled={!request.planId}>Ask for this plan</Button>
            </form>
          </div>
        )}
      </Sheet>
      <SupportAccess data={data} reload={reload} />
    </>
  );
}

function SupportAccess({ data, reload }: { data: Billing; reload: () => Promise<void> }) {
  const actions = useActions();
  const [form, setForm] = useState({ level: 'view' as 'view' | 'full', hours: 4, reason: '' });
  const grant = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('grant', async () => { await api('/support/grant', { body: form }); await reload(); }, 'Support can come in now.');
  };
  const end = () => void actions.run('end', async () => { await api('/support/grant', { method: 'DELETE' }); await reload(); }, 'Support access ended. Anyone inside has left.');
  return (
    <Sheet title="Support access" aside={<LifeBuoy className="size-5 text-muted" aria-hidden="true" />}>
      {actions.messages}
      <p className="mb-3 text-small text-muted">ClaimsFlow support never sees your files unless an Owner allows it here, for a set time. Every step they take is written to your audit trail, and walled clients stay hidden from them.</p>
      {data.support ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-fg px-4 py-3">
          <p className="text-small"><strong>Support may {data.support.level === 'full' ? 'look and act' : 'look only'}</strong> until {formatTime(data.support.expiresAt)}.<span className="block text-caption text-muted">Allowed by {data.support.grantedBy}{data.support.reason ? `: ${data.support.reason}` : ''}</span></p>
          {data.isOwner && <Button variant="danger" busy={actions.busy === 'end'} onClick={end}>End now</Button>}
        </div>
      ) : !data.isOwner ? <p className="text-small">Support is not allowed in. Only an Owner can change this.</p> : (
        <form className="grid gap-3" onSubmit={grant}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="What support may do">
              <select className={inputClass} value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value as 'view' | 'full' })}>
                <option value="view">Look only</option>
                <option value="full">Look and act (not people or user types)</option>
              </select>
            </Field>
            <Field label="For how long">
              <select className={inputClass} value={form.hours} onChange={(e) => setForm({ ...form, hours: Number(e.target.value) })}>
                {data.supportHours.map((h) => <option key={h} value={h}>{h < 24 ? `${h} hour${h === 1 ? '' : 's'}` : `${h / 24} day${h === 24 ? '' : 's'}`}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Why (optional)"><input className={inputClass} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Such as: the monthly report looks wrong" /></Field>
          <Button type="submit" variant="main" busy={actions.busy === 'grant'}>Let support in</Button>
        </form>
      )}
    </Sheet>
  );
}
