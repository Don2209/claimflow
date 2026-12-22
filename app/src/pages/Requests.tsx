import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api, can, type DocRequest } from '../api';
import { Empty, Tabs, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, formatTime, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Settings = { approval: boolean; remindAfterDays: number; maxReminders: number };
const statusText: Record<string, string> = { draft: 'Draft', approved: 'Approved', sent: 'Sent', fulfilled: 'Fulfilled', cancelled: 'Withdrawn' };

/** Requests for missing documents. ClaimsFlow drafts them; a person checks and sends them, unless the organisation chose to send them automatically. */
export function Requests() {
  const { user, meta, reloadMeta } = useOutletContext<ShellContext>();
  const [tab, setTab] = useState<'draft' | 'sent' | 'closed'>('draft');
  const { data, error, reload } = useLoad(() => api<DocRequest[]>(`/requests?status=${tab}`), [tab]);
  const actions = useActions();
  const after = async () => {
    await reload();
    reloadMeta();
  };

  return (
    <>
      <PageTitle title="Requests" />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">
        When a {meta.industry.words.file} is missing a required document, ClaimsFlow writes the request for you. Check the wording, then send it. Reminders follow on their own, and the request closes when the documents arrive.
      </p>
      {actions.messages}
      <Tabs label="Show" value={tab} onChange={setTab} options={[['draft', `To approve${meta.counts.draftsToApprove ? ` (${meta.counts.draftsToApprove})` : ''}`], ['sent', 'Sent, waiting'], ['closed', 'Closed']]} />
      {error ? <Notice tone="danger">{error}</Notice> : !data ? <Loading /> : !data.length ? (
        <Empty title={tab === 'draft' ? 'No drafts to check.' : tab === 'sent' ? 'Nothing outstanding.' : 'Nothing closed yet.'} />
      ) : (
        <ul className="grid gap-3">{data.map((request) => <RequestCard key={request.id} request={request} actions={actions} canApprove={can(user, 'requests.approve')} canEdit={can(user, 'requests.send')} sending={meta.sending} onChange={after} />)}</ul>
      )}
      {can(user, 'settings.manage') && <RequestSettings />}
    </>
  );
}

function RequestCard({ request, actions, canApprove, canEdit, sending, onChange }: {
  request: DocRequest; actions: ReturnType<typeof useActions>; canApprove: boolean; canEdit: boolean; sending: boolean; onChange: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ to: request.to, subject: request.subject, body: request.body });
  const open = ['draft', 'approved'].includes(request.status);
  const needsApprover = request.createdBy === 'ClaimsFlow' && !request.edited && !canApprove;
  const busy = actions.busy === request.id;

  const save = () => actions.run(request.id, async () => {
    await api(`/requests/${request.id}`, { method: 'PUT', body: draft });
    setEditing(false);
    await onChange();
  }, 'Changes saved.');
  const send = (viaOwnEmail: boolean) => actions.run(request.id, async () => {
    if (viaOwnEmail) window.location.href = `mailto:${encodeURIComponent(request.to)}?subject=${encodeURIComponent(request.subject)}&body=${encodeURIComponent(request.body)}`;
    await api(`/requests/${request.id}/send`, { body: { viaOwnEmail } });
    await onChange();
  }, viaOwnEmail ? 'Marked as sent from your own email.' : `Sent to ${request.to}.`);
  const cancel = () => actions.run(request.id, async () => {
    await api(`/requests/${request.id}/cancel`, { body: {} });
    await onChange();
  }, 'Request withdrawn.');

  return (
    <li>
      <Sheet>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-caption text-muted">
              <Link className="font-semibold text-fg underline" to={`/claims/${request.claimId}`}>{request.ref}</Link>
              {request.claimantName ? ` · ${request.claimantName}` : ''} · to {request.to || 'no address yet'}
            </p>
            <h2 className="mt-0.5 font-semibold">{request.subject}</h2>
          </div>
          <div className="text-right text-caption">
            <Tag strong={request.status === 'draft'}>{statusText[request.status] ?? request.status}</Tag>
            <p className="mt-1 text-muted">
              {request.sentAt ? `Sent ${formatTime(request.sentAt)}${request.approvedBy ? ` by ${request.approvedBy}` : ''}` : `Drafted by ${request.createdBy} ${formatTime(request.createdAt)}`}
            </p>
            {request.remindersSent > 0 && <p className="text-muted">{request.remindersSent} reminder{request.remindersSent > 1 ? 's' : ''} sent</p>}
            {request.fulfilledAt && <p className="text-muted">Arrived {formatTime(request.fulfilledAt)}</p>}
          </div>
        </div>
        <ul className="mt-2 flex flex-wrap gap-1">{request.items.map((item) => <li key={item}><Tag>{item}</Tag></li>)}</ul>
        {editing ? (
          <div className="mt-3 grid gap-3">
            <Field label="To"><input className={inputClass} type="email" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></Field>
            <Field label="Subject"><input className={inputClass} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></Field>
            <Field label="Message"><textarea className={`${inputClass} min-h-48`} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></Field>
            <div className="flex gap-2"><Button variant="main" busy={busy} onClick={() => void save()}>Save</Button><Button onClick={() => setEditing(false)}>Cancel</Button></div>
          </div>
        ) : (
          <details className="mt-3">
            <summary className="cursor-pointer text-caption font-semibold">Read the message</summary>
            <pre className="mt-2 whitespace-pre-wrap rounded-md border border-line bg-canvas p-3 font-sans text-small">{request.body}</pre>
          </details>
        )}
        {open && !editing && (canEdit || canApprove) && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
            {needsApprover ? <p className="text-caption text-muted">A drafted request needs someone who can approve requests. You can edit it, which makes it yours to send.</p> : (
              <>
                {sending && <Button variant="main" busy={busy} disabled={!request.to} onClick={() => void send(false)}>{canApprove ? 'Approve and send' : 'Send'}</Button>}
                <Button busy={busy} disabled={!request.to} onClick={() => void send(true)}>Send from my own email</Button>
              </>
            )}
            {canEdit && <Button onClick={() => setEditing(true)}>Edit</Button>}
            <Button variant="danger" busy={busy} onClick={() => void cancel()}>Withdraw</Button>
          </div>
        )}
        {request.status === 'sent' && (canEdit || canApprove) && (
          <div className="mt-4 border-t border-line pt-3"><Button variant="danger" busy={busy} onClick={() => void cancel()}>Withdraw</Button></div>
        )}
      </Sheet>
    </li>
  );
}

function RequestSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const actions = useActions();
  useEffect(() => {
    void api<Settings>('/settings/requests').then(setSettings).catch(() => undefined);
  }, []);
  if (!settings) return null;
  return (
    <Sheet title="How requests go out" className="mt-6">
      {actions.messages}
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="flex items-start gap-2 text-small">
          <input type="checkbox" className="mt-1" checked={settings.approval} onChange={(e) => setSettings({ ...settings, approval: e.target.checked })} />
          <span className="font-semibold">A person approves each request<span className="block text-caption font-normal text-muted">Turn off to send drafted requests automatically.</span></span>
        </label>
        <Field label="Remind after (days)" hint="0 means no reminders.">
          <input className={inputClass} type="number" min={0} max={60} value={settings.remindAfterDays} onChange={(e) => setSettings({ ...settings, remindAfterDays: Number(e.target.value) })} />
        </Field>
        <Field label="Reminders at most">
          <input className={inputClass} type="number" min={0} max={10} value={settings.maxReminders} onChange={(e) => setSettings({ ...settings, maxReminders: Number(e.target.value) })} />
        </Field>
      </div>
      <Button className="mt-4" variant="main" busy={actions.busy === 'save'} onClick={() => void actions.run('save', () => api('/settings/requests', { method: 'PUT', body: settings }), 'Saved.')}>Save</Button>
    </Sheet>
  );
}
