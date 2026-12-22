import { useState, type FormEvent } from 'react';
import { Star } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, can, type VendorPack } from '../api';
import { CopyLink, Empty, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, formatTime, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

export type Vendor = {
  id: string; name: string; contact: string; email: string; phone: string; services: string[]; regions: string; status: 'active' | 'paused'; note: string; joined: boolean; lastLoginAt: string | null;
  stats: { open: number; completed: number; overdue: number; rating: number | null; ratings: number; turnaroundDays: number | null; onTime: number | null; spend: number };
};
const blank = { name: '', contact: '', email: '', phone: '', services: [] as string[], regions: '', note: '' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function Stars({ value }: { value: number | null }) {
  if (value === null) return <span className="text-caption text-muted">Not rated yet</span>;
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`${value} of 5`}>
      {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cn('size-3.5', n <= Math.round(value) ? 'fill-current' : 'opacity-30')} aria-hidden="true" />)}
      <span className="ml-1 text-caption tabular-nums">{value}</span>
    </span>
  );
}

/** The outside firms the organisation sends work to: how each is doing, and a link for each to join. */
export function Vendors() {
  const { user } = useOutletContext<ShellContext>();
  const pack = useLoad(() => api<VendorPack>('/vendors/pack'));
  const { data, error, reload } = useLoad(() => api<Vendor[]>('/vendors'));
  const [form, setForm] = useState(blank);
  const [invite, setInvite] = useState<{ name: string; link: string; emailed: boolean } | null>(null);
  const [service, setService] = useState('');
  const actions = useActions();
  const manage = can(user, 'vendors.manage');
  const words = pack.data?.words ?? 'vendors';
  const word = pack.data?.word ?? 'vendor';

  const add = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('add', async () => {
      const made = await api<Vendor & { inviteLink: string | null; emailed: boolean }>('/vendors', { body: form });
      setInvite(made.inviteLink ? { name: made.name, link: made.inviteLink, emailed: made.emailed } : null);
      setForm(blank);
      await reload();
    }, `${form.name} added.`);
  };
  const setStatus = (v: Vendor, status: 'active' | 'paused') => void actions.run(v.id, async () => {
    await api(`/vendors/${v.id}`, { method: 'PATCH', body: { status } });
    await reload();
  }, status === 'paused' ? `${v.name} paused. They cannot take new work or act on open work.` : `${v.name} is active again.`);
  const resend = (v: Vendor) => void actions.run(`i${v.id}`, async () => {
    const sent = await api<{ link: string; emailed: boolean }>(`/vendors/${v.id}/invite`, { method: 'POST' });
    setInvite({ name: v.name, ...sent });
  });
  const toggle = (s: string) => setForm({ ...form, services: form.services.includes(s) ? form.services.filter((x) => x !== s) : [...form.services, s] });
  const shown = (data ?? []).filter((v) => !service || v.services.includes(service));
  const services = [...new Set((data ?? []).flatMap((v) => v.services))].sort();

  return (
    <>
      <PageTitle title={cap(words)} />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">The outside {words} you send work to. They sign in to their own page, see only the work you send and the documents you share, add their reports straight into the file and send their invoices.</p>
      {actions.messages}
      {invite && (
        <div className="mb-4">
          <Notice tone="ok">
            <span className="block font-semibold">Send this link to {invite.name}.</span>
            <span className="mb-2 block">{invite.emailed ? 'It was also emailed to them.' : 'It works once, for 14 days, and lets them choose a password.'}</span>
            <CopyLink link={invite.link} />
          </Notice>
        </div>
      )}
      <div className={cn('grid gap-6', manage && 'lg:grid-cols-[1fr_22rem]')}>
        <div className="min-w-0">
          {services.length > 1 && (
            <div className="mb-3 flex flex-wrap gap-1.5">
              {['', ...services].map((s) => (
                <button key={s || 'all'} type="button" onClick={() => setService(s)} aria-pressed={service === s}
                  className={cn('min-h-8 rounded-full border px-3 text-caption font-semibold', service === s ? 'border-fg bg-fg text-canvas' : 'border-line-strong hover:bg-fg hover:text-canvas')}>
                  {s || 'All'}
                </button>
              ))}
            </div>
          )}
          {error ? <Notice tone="danger">{error}</Notice> : !data ? <Loading /> : !data.length ? (
            <Empty title={`No ${words} yet`}>{manage ? `Add the first ${word} to start sending work out.` : `Ask a manager to add ${words}.`}</Empty>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {shown.map((v) => (
                <article key={v.id} className={cn('rounded-sm bg-paper p-4 text-paper-ink shadow-outline', v.status === 'paused' && 'opacity-60')}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="truncate text-[1.05rem] font-bold">{v.name}</h2>
                      <p className="truncate text-caption text-muted">{[v.contact, v.email, v.phone].filter(Boolean).join(' · ')}</p>
                    </div>
                    {v.status === 'paused' ? <Tag>Paused</Tag> : v.joined ? <Stars value={v.stats.rating} /> : <Tag>Invited</Tag>}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1">{v.services.map((s) => <Tag key={s}>{s}</Tag>)}</div>
                  {v.regions && <p className="mt-2 text-caption text-muted">Covers {v.regions}</p>}
                  <dl className="mt-3 grid grid-cols-4 gap-2 border-t border-line pt-3 text-center">
                    <Figure label="Open" value={v.stats.open} warn={v.stats.overdue ? `${v.stats.overdue} late` : ''} />
                    <Figure label="Done" value={v.stats.completed} />
                    <Figure label="On time" value={v.stats.onTime === null ? '–' : `${v.stats.onTime}%`} />
                    <Figure label="Days" value={v.stats.turnaroundDays ?? '–'} />
                  </dl>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-caption text-muted">{v.stats.spend ? `${v.stats.spend.toLocaleString('en')} approved` : 'No invoices yet'}{v.lastLoginAt ? ` · seen ${formatTime(v.lastLoginAt)}` : ''}</span>
                    {manage && (
                      <span className="flex gap-1.5">
                        {!v.joined && <Button busy={actions.busy === `i${v.id}`} onClick={() => resend(v)}>New link</Button>}
                        {v.status === 'active'
                          ? <Button busy={actions.busy === v.id} onClick={() => setStatus(v, 'paused')}>Pause</Button>
                          : <Button busy={actions.busy === v.id} onClick={() => setStatus(v, 'active')}>Resume</Button>}
                      </span>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
        {manage && (
          <Sheet title={`Add a ${word}`}>
            <form className="grid gap-3" onSubmit={add}>
              <Field label="Firm or name"><input className={inputClass} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Contact person"><input className={inputClass} value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></Field>
              <Field label="Email" hint="They sign in with this. One account works for every client that uses ClaimsFlow."><input type="email" className={inputClass} required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
              <Field label="Phone"><input className={inputClass} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
              <fieldset>
                <legend className="mb-1 text-caption font-semibold">Services</legend>
                <div className="flex flex-wrap gap-1.5">
                  {(pack.data?.services ?? []).map((s) => (
                    <button key={s} type="button" onClick={() => toggle(s)} aria-pressed={form.services.includes(s)}
                      className={cn('min-h-8 rounded-full border px-3 text-caption font-semibold', form.services.includes(s) ? 'border-fg bg-fg text-canvas' : 'border-line-strong hover:border-fg')}>
                      {s}
                    </button>
                  ))}
                </div>
              </fieldset>
              <Field label="Areas they cover"><input className={inputClass} value={form.regions} onChange={(e) => setForm({ ...form, regions: e.target.value })} placeholder="Such as: Windhoek, Swakopmund" /></Field>
              <Field label="Note for your team"><textarea className={inputClass} rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
              <Button type="submit" variant="main" busy={actions.busy === 'add'} disabled={!form.services.length}>Add and invite</Button>
            </form>
          </Sheet>
        )}
      </div>
    </>
  );
}

function Figure({ label, value, warn }: { label: string; value: string | number; warn?: string }) {
  return (
    <div>
      <dd className="text-[1.15rem] font-bold leading-none tabular-nums">{value}</dd>
      <dt className="mt-1 text-[0.7rem] text-muted">{warn ? <span className="font-semibold text-danger">{warn}</span> : label}</dt>
    </div>
  );
}
