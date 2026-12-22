import { useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, Download, LogOut } from 'lucide-react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { LogoMark } from '@/components/Logo';
import { cn } from '@/lib/cn';
import { api, ApiError, uploadFiles, type Job } from '../api';
import { Empty, Tag, useActions } from '../parts';
import { Button, DropZone, Field, formatDate, formatTime, inputClass, Loading, Notice, Sheet, useLoad } from '../ui';

type Me = { name: string; email: string; clients: { name: string; logo: string }[] };
type ListJob = Job & { client: string; ref: string };
type JobDetail = Job & {
  client: string; clientLogo: string; word: string; directUploads: boolean;
  file: { ref: string; word: string; person: { label: string; value: string }; subject: { label: string; value: string } | null };
  documents: { id: string; filename: string }[]; reports: { id: string; filename: string; at: string }[];
};

/** The vendor's own pages: every job each client has sent them, one place for all of them. */
export function VendorPortal() {
  return (
    <Routes>
      <Route path="join/:token" element={<Join />} />
      <Route path="jobs/:id" element={<Signed><JobPage /></Signed>} />
      <Route path="*" element={<Signed><JobList /></Signed>} />
    </Routes>
  );
}

function Frame({ children, me, onSignOut }: { children: ReactNode; me?: Me | null; onSignOut?: () => void }) {
  return (
    <div className="min-h-dvh bg-sunken/60">
      <header className="ink bg-canvas text-fg">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <Link to="/vendor" className="inline-flex items-center gap-2 font-display text-[1.35rem] font-extrabold"><LogoMark /> ClaimsFlow <span className="text-caption font-semibold text-muted">for partners</span></Link>
          {me && (
            <span className="flex items-center gap-3">
              <span className="hidden text-right text-caption sm:block"><span className="block font-semibold">{me.name}</span><span className="text-muted">{me.email}</span></span>
              <button type="button" onClick={onSignOut} className="grid size-10 place-items-center rounded-md hover:bg-fg hover:text-canvas" aria-label="Sign out"><LogOut className="size-5" aria-hidden="true" /></button>
            </span>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6 sm:py-8">{children}</main>
    </div>
  );
}

/** Shows the sign-in form until the vendor is signed in. */
function Signed({ children }: { children: ReactNode }) {
  const me = useLoad(() => api<Me>('/vendor/me'));
  const signOut = () => void api('/vendor/logout', { method: 'POST' }).finally(() => me.setData(null)).then(() => window.location.assign('/vendor'));
  if (!me.data && !me.error) return <Frame><Loading /></Frame>;
  if (!me.data) return <Frame><SignIn onDone={() => void me.reload()} /></Frame>;
  return <Frame me={me.data} onSignOut={signOut}>{children}</Frame>;
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/vendor/login', { body: form });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto max-w-md py-8">
      <h1 className="font-display text-display-sm font-bold">Your work from every client</h1>
      <p className="mb-5 mt-1 text-small text-muted">Sign in to see the jobs clients have sent you, add your reports and send invoices.</p>
      <Sheet>
        <form className="grid gap-3" onSubmit={submit}>
          {error && <Notice tone="danger">{error}</Notice>}
          <Field label="Email"><input type="email" autoComplete="email" required className={inputClass} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password"><input type="password" autoComplete="current-password" required className={inputClass} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Button type="submit" variant="main" busy={busy}>Sign in</Button>
          <p className="text-caption text-muted">No password yet? Use the link in the email from your client. Forgotten it? Ask the client to send a new link.</p>
        </form>
      </Sheet>
    </div>
  );
}

function Join() {
  const { token } = useParams();
  const invite = useLoad(() => api<{ email: string; name: string }>(`/vendor/join/${token}`), [token]);
  const [form, setForm] = useState({ name: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/vendor/join/${token}`, { body: { password: form.password, name: form.name.trim() || undefined } });
      navigate('/vendor');
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Frame>
      <div className="mx-auto max-w-md py-8">
        {invite.error ? <Notice tone="danger">{invite.error}</Notice> : !invite.data ? <Loading /> : (
          <>
            <h1 className="font-display text-display-sm font-bold">Welcome</h1>
            <p className="mb-5 mt-1 text-small text-muted">Choose a password for {invite.data.email}. It works for every client that sends you work through ClaimsFlow.</p>
            <Sheet>
              <form className="grid gap-3" onSubmit={submit}>
                {error && <Notice tone="danger">{error}</Notice>}
                <Field label="Your name"><input className={inputClass} placeholder={invite.data.name} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
                <Field label="Password" hint="At least 10 characters."><input type="password" autoComplete="new-password" required minLength={10} className={inputClass} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
                <Button type="submit" variant="main" busy={busy}>Start</Button>
              </form>
            </Sheet>
          </>
        )}
      </div>
    </Frame>
  );
}

const open = (j: Job) => ['sent', 'accepted', 'in_progress', 'submitted'].includes(j.status);

function JobList() {
  const { data, error } = useLoad(() => api<ListJob[]>('/vendor/jobs'));
  const [show, setShow] = useState<'open' | 'done'>('open');
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const waiting = data.filter((j) => j.status === 'sent').length;
  const shown = data.filter((j) => (show === 'open' ? open(j) : !open(j)));
  const owed = data.filter((j) => j.invoiceStatus === 'approved').reduce((s, j) => s + (j.invoiceAmount ?? 0), 0);
  return (
    <>
      <h1 className="font-display text-display-md font-bold">Your work</h1>
      <div className="mb-5 mt-4 grid grid-cols-3 gap-3">
        <Count label="Waiting for your answer" value={waiting} strong={waiting > 0} />
        <Count label="Open" value={data.filter(open).length} />
        <Count label="Approved, not yet paid" value={owed ? owed.toLocaleString('en') : '0'} />
      </div>
      <div className="mb-3 flex gap-1.5">
        {(['open', 'done'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setShow(k)} aria-pressed={show === k} className={cn('min-h-9 rounded-full border px-3.5 text-caption font-semibold', show === k ? 'border-fg bg-fg text-canvas' : 'border-line-strong bg-surface hover:bg-fg hover:text-canvas')}>
            {k === 'open' ? 'Open' : 'Finished'}
          </button>
        ))}
      </div>
      {!shown.length ? <Empty title={show === 'open' ? 'Nothing open' : 'Nothing finished yet'}>{show === 'open' ? 'New work from your clients will appear here, and you will get an email.' : ''}</Empty> : (
        <ul className="grid gap-2.5">
          {shown.map((j) => (
            <li key={j.id}>
              <Link to={`/vendor/jobs/${j.id}`} className="flex flex-wrap items-center justify-between gap-3 rounded-sm bg-paper p-4 text-paper-ink shadow-outline transition-shadow hover:shadow-window">
                <span className="min-w-0">
                  <span className="block font-semibold">{j.service} <span className="font-normal text-muted">· {j.client}</span></span>
                  <span className="block text-caption text-muted">{j.ref} · sent {formatDate(j.createdAt)}{j.dueAt ? ` · needed by ${formatDate(j.dueAt)}` : ''}</span>
                </span>
                <span className="flex flex-wrap gap-1">
                  {j.overdue && <Tag strong>Late</Tag>}
                  {j.invoiceStatus === 'rejected' && <Tag strong>Invoice sent back</Tag>}
                  <Tag strong={j.status === 'sent'}>{j.status === 'sent' ? 'New: answer needed' : j.statusLabel}</Tag>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Count({ label, value, strong }: { label: string; value: number | string; strong?: boolean }) {
  return (
    <div className={cn('rounded-sm p-4 shadow-outline', strong ? 'ink bg-canvas text-fg' : 'bg-paper text-paper-ink')}>
      <p className="text-[1.6rem] font-bold leading-none tabular-nums">{value}</p>
      <p className="mt-1 text-caption text-muted">{label}</p>
    </div>
  );
}

function JobPage() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(() => api<JobDetail>(`/vendor/jobs/${id}`), [id]);
  const actions = useActions();
  const [quote, setQuote] = useState({ amount: '', note: '' });
  const [invoice, setInvoice] = useState({ amount: '', note: '' });
  const [progress, setProgress] = useState<number | undefined>(undefined);
  if (error) return <><Back /><Notice tone="danger">{error}</Notice></>;
  if (!data) return <Loading />;
  const num = (s: string) => Number(s.replace(/[, ]/g, '')) || undefined;
  const act = (action: string, body: Record<string, unknown>, message: string) => void actions.run(action, async () => { await api(`/vendor/jobs/${data.id}/${action}`, { body }); await reload(); }, message);
  const add = async (files: File[]) => {
    if (!files.length) return;
    setProgress(0);
    await actions.run('upload', async () => {
      const result = await uploadFiles(`/vendor/jobs/${data.id}/reports`, files, setProgress, {}, data.directUploads ? `vendor-${data.id}` : undefined);
      if (result.rejected.length) throw new ApiError(result.rejected.join(' '), 400);
      await reload();
    }, 'Added to the file.');
    setProgress(undefined);
  };
  const working = ['accepted', 'in_progress', 'submitted'].includes(data.status);
  const canInvoice = ['accepted', 'in_progress', 'submitted', 'completed'].includes(data.status) && !['approved', 'paid', 'submitted'].includes(data.invoiceStatus);

  return (
    <>
      <Back />
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-caption font-semibold uppercase tracking-wide text-muted">{data.client}</p>
          <h1 className="font-display text-display-md font-bold">{data.service}</h1>
          <p className="text-small text-muted">{data.file.word.charAt(0).toUpperCase() + data.file.word.slice(1)} {data.file.ref} · sent {formatTime(data.createdAt)} by {data.createdBy}</p>
        </div>
        <span className="flex gap-1">{data.overdue && <Tag strong>Late</Tag>}<Tag strong={data.status === 'sent'}>{data.status === 'sent' ? 'New: answer needed' : data.statusLabel}</Tag></span>
      </div>
      {actions.messages}
      <div className="grid gap-4 lg:grid-cols-[1fr_20rem]">
        <div className="grid min-w-0 content-start gap-4">
          <Sheet title="What they need">
            <dl className="mb-3 grid gap-x-6 gap-y-2 text-small sm:grid-cols-2">
              <div><dt className="text-caption text-muted">{data.file.person.label}</dt><dd className="font-semibold">{data.file.person.value || '–'}</dd></div>
              {data.file.subject && <div><dt className="text-caption text-muted">{data.file.subject.label}</dt><dd className="font-semibold">{data.file.subject.value || '–'}</dd></div>}
              <div><dt className="text-caption text-muted">Needed by</dt><dd className="font-semibold">{data.dueAt ? formatDate(data.dueAt) : 'No date given'}</dd></div>
            </dl>
            {data.instructions ? <p className="whitespace-pre-line text-body">{data.instructions}</p> : <p className="text-small text-muted">No instructions were added.</p>}
          </Sheet>

          {data.status === 'sent' && (
            <Sheet title="Will you take this on?">
              <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                <Field label="Your quote (optional)"><input className={inputClass} inputMode="decimal" value={quote.amount} onChange={(e) => setQuote({ ...quote, amount: e.target.value })} /></Field>
                <Field label="Note for the client (optional)"><input className={inputClass} value={quote.note} onChange={(e) => setQuote({ ...quote, note: e.target.value })} placeholder="Such as: on site Friday morning" /></Field>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="main" busy={actions.busy === 'accept'} onClick={() => act('accept', { amount: num(quote.amount), note: quote.note }, 'Accepted. The client has been told.')}>Accept</Button>
                <Button busy={actions.busy === 'decline'} onClick={() => window.confirm('Decline this job? The client will be told.') && act('decline', { note: quote.note }, 'Declined. The client has been told.')}>Decline</Button>
              </div>
            </Sheet>
          )}

          {(working || data.reports.length > 0) && (
            <Sheet title="Your reports">
              {data.reports.length > 0 && (
                <ul className="mb-3 grid gap-1.5">
                  {data.reports.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 text-small">
                      <span className="truncate font-semibold">{r.filename}</span><span className="text-caption text-muted">{formatTime(r.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {working && <DropZone onFiles={(files) => void add(files)} busy={actions.busy === 'upload'} progress={progress} label="Add your report, photos or certificates" />}
              {working && data.status !== 'submitted' && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                  <Button variant="main" disabled={!data.reports.length} busy={actions.busy === 'submit'} onClick={() => act('submit', {}, 'Handed in. The client has been told.')}>Hand in the work</Button>
                  {!data.reports.length && <span className="text-caption text-muted">Add a report first.</span>}
                </div>
              )}
              {data.status === 'submitted' && <p className="mt-3 text-small">Handed in {formatTime(data.submittedAt)}. You can still add to it.</p>}
            </Sheet>
          )}

          {(canInvoice || data.invoiceStatus !== 'none') && (
            <Sheet title="Invoice">
              {data.invoiceStatus !== 'none' && data.invoiceAmount !== null && (
                <p className="mb-3 text-small">
                  <strong className="tabular-nums">{data.invoiceAmount.toLocaleString('en')}</strong>{' '}
                  {{ submitted: 'sent, waiting for approval', approved: 'approved, payment to follow', paid: 'paid', rejected: 'sent back' }[data.invoiceStatus]}
                  {data.invoiceStatus === 'rejected' && data.invoiceReason && <span className="mt-1 block rounded-md bg-danger-soft px-3 py-2 text-danger">{data.invoiceReason}</span>}
                </p>
              )}
              {canInvoice && (
                <div className="grid gap-3 sm:grid-cols-[10rem_1fr_auto] sm:items-end">
                  <Field label="Amount"><input className={inputClass} inputMode="decimal" required value={invoice.amount} onChange={(e) => setInvoice({ ...invoice, amount: e.target.value })} /></Field>
                  <Field label="Details (optional)"><input className={inputClass} value={invoice.note} onChange={(e) => setInvoice({ ...invoice, note: e.target.value })} placeholder="Your invoice number, what it covers" /></Field>
                  <Button variant="main" disabled={!num(invoice.amount)} busy={actions.busy === 'invoice'} onClick={() => act('invoice', { amount: num(invoice.amount), note: invoice.note }, 'Invoice sent.')}>Send invoice</Button>
                </div>
              )}
            </Sheet>
          )}
          {data.rating !== null && <Notice tone="ok">{data.client} rated this work {data.rating} of 5{data.ratingNote ? `: “${data.ratingNote}”` : '.'}</Notice>}
        </div>

        <Sheet title="Documents shared with you" className="content-start self-start">
          {!data.documents.length ? <p className="text-small text-muted">None for this job.</p> : (
            <ul className="grid gap-1.5">
              {data.documents.map((d) => (
                <li key={d.id}>
                  <a href={`/api/vendor/jobs/${data.id}/documents/${d.id}`} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-small font-semibold hover:border-fg">
                    <Download className="size-4 shrink-0" aria-hidden="true" /><span className="truncate">{d.filename}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-caption text-muted">Opening a document is recorded in the client's file.</p>
        </Sheet>
      </div>
    </>
  );
}

const Back = () => <Link to="/vendor" className="mb-3 inline-flex items-center gap-1 text-small font-semibold hover:underline"><ArrowLeft className="size-4" aria-hidden="true" /> All your work</Link>;
