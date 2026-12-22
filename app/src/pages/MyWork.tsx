import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api, type Decision } from '../api';
import { Empty, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, formatDate, formatTime, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Work = {
  tasks: { id: string; title: string; ref: string; claimId: string; dueAt: string | null; createdBy: string }[];
  approvals: Decision[]; waitingOnOthers: Decision[]; overdue: number;
};

/** Everything waiting for this person, in one place: tasks, decisions to approve, and their own overdue files. */
export function MyWork() {
  const { meta, reloadMeta } = useOutletContext<ShellContext>();
  const { words } = meta.industry;
  const { data, error, reload } = useLoad(() => api<Work>('/my-work'));
  const actions = useActions();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const after = async () => { await reload(); reloadMeta(); };

  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const late = (due: string | null) => Boolean(due && Date.parse(due) < Date.now());
  const settle = (decision: Decision, approve: boolean) => actions.run(decision.id, async () => {
    await api(`/decisions/${decision.id}/${approve ? 'approve' : 'reject'}`, { body: { note: notes[decision.id] ?? '' } });
    await after();
  }, approve ? `${decision.ref}: approved.` : `${decision.ref}: sent back.`);

  return (
    <>
      <PageTitle title="My work" />
      {actions.messages}
      {data.overdue > 0 && (
        <div className="mb-4"><Notice tone="danger">{data.overdue} of your {data.overdue === 1 ? words.file : words.files} {data.overdue === 1 ? 'is' : 'are'} past the turnaround target. <Link className="font-semibold underline" to="/?due=overdue">See them</Link></Notice></div>
      )}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Sheet title={`Decisions to approve${data.approvals.length ? ` (${data.approvals.length})` : ''}`}>
          {!data.approvals.length ? <p className="text-small text-muted">Nothing waiting for your approval.</p> : (
            <ul className="grid gap-3">
              {data.approvals.map((decision) => (
                <li key={decision.id} className="rounded-md border border-line p-3">
                  <p className="text-small"><Link className="font-semibold underline" to={`/claims/${decision.claimId}`}>{decision.ref}</Link> · {decision.outcomeLabel}{decision.amount ? `, ${decision.amount.toLocaleString()}` : ''}</p>
                  <p className="text-caption text-muted">By {decision.requestedBy}, {formatTime(decision.createdAt)}</p>
                  {decision.note && <p className="mt-1 text-small">{decision.note}</p>}
                  <textarea aria-label="Note" placeholder="Note (needed to send it back)" className="mt-2 min-h-16 w-full rounded-md border border-line-strong bg-surface p-2 text-small"
                    value={notes[decision.id] ?? ''} onChange={(e) => setNotes({ ...notes, [decision.id]: e.target.value })} />
                  <div className="mt-2 flex gap-2">
                    <Button variant="main" busy={actions.busy === decision.id} onClick={() => void settle(decision, true)}>Approve</Button>
                    <Button busy={actions.busy === decision.id} onClick={() => void settle(decision, false)}>Send back</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Sheet>

        <Sheet title={`My tasks${data.tasks.length ? ` (${data.tasks.length})` : ''}`}>
          {!data.tasks.length ? <Empty title="All done.">Tasks colleagues give you on a {words.file} appear here.</Empty> : (
            <ul className="grid gap-1.5">
              {data.tasks.map((task) => (
                <li key={task.id} className="flex items-start gap-3 rounded-md border border-line px-3 py-2">
                  <input type="checkbox" aria-label={`Done: ${task.title}`} className="mt-1" disabled={actions.busy === task.id}
                    onChange={() => void actions.run(task.id, async () => { await api(`/tasks/${task.id}`, { method: 'PATCH', body: { done: true } }); await after(); }, 'Task done.')} />
                  <span className="min-w-0 flex-1 text-small">
                    {task.title}
                    <span className="block text-caption text-muted"><Link className="underline" to={`/claims/${task.claimId}`}>{task.ref}</Link> · from {task.createdBy}</span>
                  </span>
                  {task.dueAt && <Tag strong={late(task.dueAt)}>{late(task.dueAt) ? 'Overdue' : `Due ${formatDate(task.dueAt)}`}</Tag>}
                </li>
              ))}
            </ul>
          )}
        </Sheet>

        {data.waitingOnOthers.length > 0 && (
          <Sheet title="My decisions waiting for approval">
            <ul className="grid gap-1.5 text-small">
              {data.waitingOnOthers.map((decision) => (
                <li key={decision.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span><Link className="font-semibold underline" to={`/claims/${decision.claimId}`}>{decision.ref}</Link> · {decision.outcomeLabel}{decision.amount ? `, ${decision.amount.toLocaleString()}` : ''}</span>
                  <span className="text-caption text-muted">Asked {formatTime(decision.createdAt)}</span>
                </li>
              ))}
            </ul>
          </Sheet>
        )}
      </div>
    </>
  );
}
