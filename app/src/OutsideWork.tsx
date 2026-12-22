import { useState, type FormEvent } from 'react';
import { FileText, Send, Star } from 'lucide-react';
import { cn } from '@/lib/cn';
import { api, type Claim, type Job, type VendorPack } from './api';
import { Tag, useActions } from './parts';
import { Button, Field, formatDate, formatTime, inputClass, Sheet, useLoad } from './ui';

type JobsView = {
  pack: VendorPack; jobs: (Job & { reports: { id: string; filename: string; at: string }[] })[];
  vendors: { id: string; name: string; services: string[] }[]; documents: { id: string; filename: string }[]; me: { canAssign: boolean };
};
const blank = { vendorId: '', service: '', instructions: '', dueAt: '', sharedDocs: [] as string[] };

/** Work sent to outside vendors from this file: who has it, what they handed in, their invoice and how they did. */
export function OutsideWork({ claim, onOpenDoc }: { claim: Claim; onOpenDoc: (id: string) => void }) {
  const { data, reload } = useLoad(() => api<JobsView>(`/claims/${claim.id}/jobs`), [claim.id, claim.documents.length]);
  const [form, setForm] = useState<typeof blank | null>(null);
  const [rating, setRating] = useState<{ id: string; stars: number; note: string } | null>(null);
  const actions = useActions();
  if (!data || (!data.jobs.length && !data.me.canAssign)) return null;
  const vendor = data.vendors.find((v) => v.id === form?.vendorId);
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    void actions.run('send', async () => {
      await api(`/claims/${claim.id}/jobs`, { body: { ...form, dueAt: form.dueAt || null } });
      setForm(null);
      await reload();
    }, 'Sent. They have an email and see it on their page.');
  };
  const act = (job: Job, action: string, body: Record<string, unknown> = {}, message = '') => void actions.run(`${job.id}${action}`, async () => {
    await api(`/jobs/${job.id}/${action}`, { body });
    setRating(null);
    await reload();
  }, message);
  const reject = (job: Job) => {
    const note = window.prompt('What should they correct?');
    if (note?.trim()) act(job, 'reject-invoice', { note }, 'Invoice sent back.');
  };

  return (
    <Sheet title={`Outside work${data.jobs.length ? ` (${data.jobs.length})` : ''}`} aside={data.me.canAssign && !form && (
      <Button onClick={() => setForm({ ...blank })} disabled={!data.vendors.length} title={data.vendors.length ? undefined : `Add ${data.pack.words} first`}><Send className="size-4" aria-hidden="true" /> Send work</Button>
    )}>
      {actions.messages}
      {data.me.canAssign && !data.vendors.length && !data.jobs.length && <p className="text-small text-muted">Send work to outside {data.pack.words}, such as {data.pack.services.slice(0, 3).join(', ').toLowerCase()}. Add them under {data.pack.words.charAt(0).toUpperCase() + data.pack.words.slice(1)} first.</p>}

      {form && (
        <form className="mb-4 grid gap-3 rounded-md border border-line p-4" onSubmit={send}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={data.pack.word.charAt(0).toUpperCase() + data.pack.word.slice(1)}>
              <select className={inputClass} required value={form.vendorId} onChange={(e) => setForm({ ...form, vendorId: e.target.value, service: data.vendors.find((v) => v.id === e.target.value)?.services[0] ?? '' })}>
                <option value="">Choose</option>
                {data.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </Field>
            <Field label="Service">
              <select className={inputClass} required value={form.service} onChange={(e) => setForm({ ...form, service: e.target.value })}>
                <option value="">Choose</option>
                {(vendor?.services ?? data.pack.services).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Instructions"><textarea className={inputClass} rows={3} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} placeholder="What you need, where, and anything they should know" /></Field>
          <Field label="Needed by"><input type="date" className={cn(inputClass, 'max-w-[12rem]')} value={form.dueAt} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} /></Field>
          {data.documents.length > 0 && (
            <fieldset>
              <legend className="mb-1 text-caption font-semibold">Documents they may see</legend>
              <p className="mb-2 text-caption text-muted">They see nothing else on the file: only the reference, the name, and these.</p>
              <div className="grid max-h-40 gap-1 overflow-y-auto">
                {data.documents.map((d) => (
                  <label key={d.id} className="flex items-center gap-2 text-small">
                    <input type="checkbox" checked={form.sharedDocs.includes(d.id)} onChange={(e) => setForm({ ...form, sharedDocs: e.target.checked ? [...form.sharedDocs, d.id] : form.sharedDocs.filter((x) => x !== d.id) })} />
                    <span className="truncate">{d.filename}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="flex gap-2"><Button type="submit" variant="main" busy={actions.busy === 'send'}>Send</Button><Button onClick={() => setForm(null)}>Cancel</Button></div>
        </form>
      )}

      <ul className="grid gap-3">
        {data.jobs.map((job) => (
          <li key={job.id} className="rounded-md border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold">{job.service} <span className="font-normal text-muted">· {job.vendorName}</span></p>
                <p className="text-caption text-muted">Sent {formatTime(job.createdAt)} by {job.createdBy}{job.dueAt ? ` · needed by ${formatDate(job.dueAt)}` : ''}</p>
              </div>
              <span className="flex flex-wrap gap-1">
                {job.overdue && <Tag strong>Late</Tag>}
                <Tag strong={job.status === 'submitted'}>{job.statusLabel}</Tag>
              </span>
            </div>
            {job.instructions && <p className="mt-2 whitespace-pre-line text-small">{job.instructions}</p>}
            {(job.vendorNote || job.quoteAmount !== null) && (
              <p className="mt-2 rounded-md bg-fg/[0.04] px-3 py-2 text-small">
                {job.quoteAmount !== null && <strong>Quoted {job.quoteAmount.toLocaleString('en')}. </strong>}{job.vendorNote}
              </p>
            )}
            {job.reports.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {job.reports.map((r) => (
                  <li key={r.id}><button type="button" onClick={() => onOpenDoc(r.id)} className="inline-flex items-center gap-1 rounded-full border border-line-strong px-2.5 py-1 text-caption font-semibold hover:border-fg"><FileText className="size-3.5" aria-hidden="true" />{r.filename}</button></li>
                ))}
              </ul>
            )}
            {job.invoiceStatus && job.invoiceStatus !== 'none' && job.invoiceAmount !== null && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2 text-small">
                <span>Invoice <strong className="tabular-nums">{job.invoiceAmount.toLocaleString('en')}</strong> · {{ submitted: 'waiting for approval', approved: 'approved', paid: 'paid', rejected: `sent back: ${job.invoiceReason}` }[job.invoiceStatus] ?? job.invoiceStatus}{job.invoiceNote ? <span className="block text-caption text-muted">{job.invoiceNote}</span> : null}</span>
                {data.me.canAssign && job.invoiceStatus === 'submitted' && (
                  <span className="flex gap-1.5"><Button busy={actions.busy === `${job.id}approve-invoice`} onClick={() => act(job, 'approve-invoice', {}, 'Invoice approved.')}>Approve</Button><Button onClick={() => reject(job)}>Send back</Button></span>
                )}
                {data.me.canAssign && job.invoiceStatus === 'approved' && <Button busy={actions.busy === `${job.id}paid`} onClick={() => act(job, 'paid', {}, 'Marked paid.')}>Mark paid</Button>}
              </div>
            )}
            {job.rating !== null && <p className="mt-2 text-caption">Rated {job.rating} of 5{job.ratingNote ? `: ${job.ratingNote}` : ''}</p>}
            {data.me.canAssign && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {['accepted', 'in_progress', 'submitted'].includes(job.status) && rating?.id !== job.id && <Button variant={job.status === 'submitted' ? 'main' : 'quiet'} onClick={() => setRating({ id: job.id, stars: 0, note: '' })}>Complete and rate</Button>}
                {['sent', 'accepted', 'in_progress', 'submitted'].includes(job.status) && rating?.id !== job.id && (
                  <Button busy={actions.busy === `${job.id}cancel`} onClick={() => window.confirm(`Cancel ${job.service} with ${job.vendorName}? They will be told.`) && act(job, 'cancel', {}, 'Cancelled.')}>Cancel</Button>
                )}
              </div>
            )}
            {rating?.id === job.id && (
              <div className="mt-3 grid gap-2 rounded-md border border-fg p-3">
                <p className="text-caption font-semibold">How did {job.vendorName} do?</p>
                <div className="flex gap-1" role="radiogroup" aria-label="Rating">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" role="radio" aria-checked={rating.stars === n} aria-label={`${n} of 5`} onClick={() => setRating({ ...rating, stars: n })} className="grid size-9 place-items-center rounded-full hover:bg-fg/10">
                      <Star className={cn('size-5', n <= rating.stars ? 'fill-current' : 'opacity-40')} aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <input className={inputClass} placeholder="A word for next time (optional)" value={rating.note} onChange={(e) => setRating({ ...rating, note: e.target.value })} aria-label="Note" />
                <div className="flex gap-2">
                  <Button variant="main" disabled={!rating.stars} busy={actions.busy === `${job.id}complete`} onClick={() => act(job, 'complete', { rating: rating.stars, note: rating.note }, 'Completed.')}>Complete</Button>
                  <Button onClick={() => setRating(null)}>Back</Button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
