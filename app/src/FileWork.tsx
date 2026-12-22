import { useState, type FormEvent } from 'react';
import { CheckSquare, Square } from 'lucide-react';
import { cn } from '@/lib/cn';
import { api, type Claim, type CustomField, type Decision } from './api';
import { Tag, useActions } from './parts';
import { Button, Field, formatDate, formatTime, inputClass, Loading, Notice, Sheet, useLoad } from './ui';

type Activity = {
  notes: { id: string; author: string; body: string; mentions: { id: string; name: string }[]; at: string }[];
  tasks: { id: string; title: string; assigneeId: string | null; assignee: string | null; dueAt: string | null; doneAt: string | null; doneBy: string | null; createdBy: string; at: string }[];
  decisions: Decision[];
  people: { id: string; name: string }[];
  outcomes: Record<string, string>;
  me: { limit: number | null; canDecide: boolean; canApprove: boolean; canWrite: boolean };
};

/** Shows @names as plain bold text. Nothing from a note is ever treated as HTML. */
function NoteText({ body, mentions }: { body: string; mentions: { name: string }[] }) {
  if (!mentions.length) return <>{body}</>;
  const names = mentions.map((m) => `@${m.name}`);
  const parts = body.split(new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g'));
  return <>{parts.map((part, i) => (names.includes(part) ? <strong key={i}>{part}</strong> : part))}</>;
}

/** Notes with mentions, tasks, and decisions with approval limits, for one file. */
export function FileWork({ claim, userId, valueWord }: { claim: Claim; userId: string; valueWord: string }) {
  const { data, error, reload } = useLoad(() => api<Activity>(`/claims/${claim.id}/activity`), [claim.id]);
  const actions = useActions();
  const [tab, setTab] = useState<'notes' | 'tasks' | 'decisions'>('notes');
  const [note, setNote] = useState('');
  const [task, setTask] = useState({ title: '', assigneeId: '', dueAt: '' });
  const [decision, setDecision] = useState({ outcome: 'approve', amount: '', note: '' });

  if (error) return <Sheet title="Notes and tasks"><Notice tone="danger">{error}</Notice></Sheet>;
  if (!data) return <Sheet title="Notes and tasks"><Loading /></Sheet>;
  const openTasks = data.tasks.filter((t) => !t.doneAt).length;
  const pending = data.decisions.find((d) => d.status === 'pending');

  const addNote = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('note', async () => {
      const res = await api<{ unseen: string }>(`/claims/${claim.id}/notes`, { body: { body: note } });
      setNote('');
      await reload();
      if (res.unseen) actions.setProblem(res.unseen);
    });
  };
  const addTask = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('task', async () => {
      await api(`/claims/${claim.id}/tasks`, { body: { title: task.title, assigneeId: task.assigneeId || null, dueAt: task.dueAt || null } });
      setTask({ title: '', assigneeId: '', dueAt: '' });
      await reload();
    }, 'Task set.');
  };
  const decide = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('decide', async () => {
      const made = await api<Decision>(`/claims/${claim.id}/decisions`, { body: { outcome: decision.outcome, amount: Number(decision.amount.replace(/[, ]/g, '')) || 0, note: decision.note } });
      setDecision({ outcome: 'approve', amount: '', note: '' });
      await reload();
      if (made.warning) actions.setProblem(made.warning);
      else actions.setDone(made.status === 'approved' ? 'Decision recorded.' : 'It is above your limit, so it has gone for approval.');
    });
  };
  const mention = (name: string) => setNote((text) => `${text}${text && !text.endsWith(' ') ? ' ' : ''}@${name} `);

  return (
    <Sheet title="Notes, tasks and decisions">
      {actions.messages}
      <div className="mb-3 flex gap-1.5" role="tablist" aria-label="Show">
        {([['notes', `Notes (${data.notes.length})`], ['tasks', `Tasks${openTasks ? ` (${openTasks} open)` : ''}`], ['decisions', `Decisions${pending ? ' (1 waiting)' : ''}`]] as const).map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={cn('min-h-9 rounded-full border px-3 text-caption font-semibold', tab === key ? 'border-fg bg-fg text-canvas' : 'border-line-strong hover:bg-fg hover:text-canvas')}>{label}</button>
        ))}
      </div>

      {tab === 'notes' && (
        <>
          {data.me.canWrite && (
            <form onSubmit={addNote} className="mb-4 grid gap-2">
              <textarea aria-label="Write a note" placeholder="Write a note. Type @ and a name to tell someone." className={`${inputClass} min-h-20`} value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex flex-wrap items-center gap-2">
                <select aria-label="Mention someone" className={`${inputClass} w-auto`} value="" onChange={(e) => { if (e.target.value) mention(e.target.value); }}>
                  <option value="">Mention someone…</option>
                  {data.people.filter((p) => p.id !== userId).map((p) => <option key={p.id} value={p.name}>{p.name}</option>)}
                </select>
                <Button type="submit" variant="main" busy={actions.busy === 'note'} disabled={!note.trim()}>Add note</Button>
              </div>
            </form>
          )}
          {!data.notes.length ? <p className="text-small text-muted">No notes yet.</p> : (
            <ol className="grid gap-3">
              {data.notes.map((n) => (
                <li key={n.id} className="border-l-2 border-line pl-3">
                  <p className="text-caption text-muted"><strong className="text-fg">{n.author}</strong> · {formatTime(n.at)}</p>
                  <p className="whitespace-pre-wrap text-small"><NoteText body={n.body} mentions={n.mentions} /></p>
                </li>
              ))}
            </ol>
          )}
        </>
      )}

      {tab === 'tasks' && (
        <>
          {data.me.canWrite && (
            <form onSubmit={addTask} className="mb-4 grid gap-2 sm:grid-cols-[1fr_10rem_9.5rem_auto] sm:items-end">
              <Field label="What needs doing"><input required minLength={2} className={inputClass} value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} /></Field>
              <Field label="For">
                <select className={inputClass} value={task.assigneeId} onChange={(e) => setTask({ ...task, assigneeId: e.target.value })}>
                  <option value="">Nobody yet</option>
                  {data.people.map((p) => <option key={p.id} value={p.id}>{p.id === userId ? `${p.name} (me)` : p.name}</option>)}
                </select>
              </Field>
              <Field label="By"><input type="date" className={inputClass} value={task.dueAt} onChange={(e) => setTask({ ...task, dueAt: e.target.value })} /></Field>
              <Button type="submit" variant="main" busy={actions.busy === 'task'}>Add</Button>
            </form>
          )}
          {!data.tasks.length ? <p className="text-small text-muted">No tasks on this file.</p> : (
            <ul className="grid gap-1.5">
              {data.tasks.map((t) => {
                const late = !t.doneAt && t.dueAt && Date.parse(t.dueAt) < Date.now();
                return (
                  <li key={t.id} className="flex items-start gap-2.5 text-small">
                    <button type="button" aria-label={t.doneAt ? `Reopen: ${t.title}` : `Done: ${t.title}`} className="mt-0.5" disabled={actions.busy === t.id}
                      onClick={() => void actions.run(t.id, async () => { await api(`/tasks/${t.id}`, { method: 'PATCH', body: { done: !t.doneAt } }); await reload(); })}>
                      {t.doneAt ? <CheckSquare className="size-5" aria-hidden="true" /> : <Square className="size-5" aria-hidden="true" />}
                    </button>
                    <span className={cn('min-w-0 flex-1', t.doneAt && 'text-muted line-through')}>
                      {t.title}
                      <span className="block text-caption text-muted no-underline">
                        {t.assignee ? `For ${t.assignee}` : 'For nobody yet'} · set by {t.createdBy}{t.doneAt && ` · done by ${t.doneBy} ${formatTime(t.doneAt)}`}
                      </span>
                    </span>
                    {t.dueAt && !t.doneAt && <Tag strong={Boolean(late)}>{late ? 'Overdue' : `By ${formatDate(t.dueAt)}`}</Tag>}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {tab === 'decisions' && (
        <>
          {data.me.canDecide && !pending && (
            <form onSubmit={decide} className="mb-4 grid gap-2">
              <div className="grid gap-2 sm:grid-cols-2">
                <Field label="Decision">
                  <select className={inputClass} value={decision.outcome} onChange={(e) => setDecision({ ...decision, outcome: e.target.value })}>
                    {Object.entries(data.outcomes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                  </select>
                </Field>
                {(decision.outcome === 'approve' || decision.outcome === 'partial') && (
                  <Field label={valueWord} hint={data.me.limit === null ? 'You can decide any amount.' : `You can decide up to ${data.me.limit.toLocaleString()} alone.`}>
                    <input required inputMode="decimal" className={inputClass} value={decision.amount} onChange={(e) => setDecision({ ...decision, amount: e.target.value })} />
                  </Field>
                )}
              </div>
              <Field label="Reasons"><textarea className={`${inputClass} min-h-16`} value={decision.note} onChange={(e) => setDecision({ ...decision, note: e.target.value })} /></Field>
              <div><Button type="submit" variant="main" busy={actions.busy === 'decide'}>Record decision</Button></div>
            </form>
          )}
          {!data.decisions.length ? <p className="text-small text-muted">No decisions yet.</p> : (
            <ul className="grid gap-2">
              {data.decisions.map((d) => (
                <li key={d.id} className="rounded-md border border-line p-3 text-small">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>{d.outcomeLabel}{d.amount ? `, ${d.amount.toLocaleString()}` : ''}</strong>
                    <Tag strong={d.status === 'pending'}>{{ pending: 'Waiting for approval', approved: 'Approved', rejected: 'Sent back', withdrawn: 'Withdrawn' }[d.status]}</Tag>
                  </div>
                  <p className="text-caption text-muted">By {d.requestedBy} {formatTime(d.createdAt)}{d.decidedBy && d.decidedBy !== d.requestedBy ? ` · ${d.status === 'approved' ? 'approved' : 'settled'} by ${d.decidedBy}` : ''}</p>
                  {d.note && <p className="mt-1 whitespace-pre-wrap">{d.note}</p>}
                  {d.decidedNote && <p className="mt-1 text-caption"><strong>{d.decidedBy}:</strong> {d.decidedNote}</p>}
                  {d.status === 'pending' && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {data.me.canApprove && d.requestedById !== userId && (
                        <>
                          <Button variant="main" busy={actions.busy === d.id} onClick={() => void actions.run(d.id, async () => { await api(`/decisions/${d.id}/approve`, { body: {} }); await reload(); }, 'Approved.')}>Approve</Button>
                          <Button busy={actions.busy === d.id} onClick={() => { const why = window.prompt('Why is it being sent back?'); if (why) void actions.run(d.id, async () => { await api(`/decisions/${d.id}/reject`, { body: { note: why } }); await reload(); }, 'Sent back.'); }}>Send back</Button>
                        </>
                      )}
                      {d.requestedById === userId && <Button busy={actions.busy === d.id} onClick={() => void actions.run(d.id, async () => { await api(`/decisions/${d.id}/withdraw`, { method: 'POST' }); await reload(); })}>Withdraw</Button>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Sheet>
  );
}

/** The organisation's own fields on this file. */
export function CustomFieldsSheet({ claim, canEdit, onSaved }: { claim: Claim; canEdit: boolean; onSaved: (next: Claim) => void }) {
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(claim.custom);
  const actions = useActions();
  if (!claim.customFields.length) return null;
  const show = (field: CustomField) => {
    const value = claim.custom[field.key];
    if (!value) return 'Not known yet';
    if (field.type === 'yesno') return value === 'yes' ? 'Yes' : 'No';
    if (field.type === 'number' && value !== 'Hidden') return Number(value).toLocaleString();
    return value;
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('save', async () => {
      const editable = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== 'Hidden'));
      onSaved(await api<Claim>(`/claims/${claim.id}`, { method: 'PATCH', body: { custom: editable } }));
      setEditing(false);
    });
  };
  return (
    <Sheet title="More details" aside={canEdit && <Button onClick={() => { setValues(claim.custom); setEditing(!editing); }}>{editing ? 'Cancel' : 'Edit'}</Button>}>
      {actions.messages}
      {editing ? (
        <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
          {claim.customFields.map((field) => {
            const hidden = claim.custom[field.key] === 'Hidden';
            const value = values[field.key] ?? '';
            const set = (next: string) => setValues({ ...values, [field.key]: next });
            return (
              <Field key={field.key} label={field.label}>
                {hidden ? <input disabled className={inputClass} value="Hidden" /> : field.type === 'select' ? (
                  <select className={inputClass} value={value} onChange={(e) => set(e.target.value)}><option value="">Not known</option>{field.options.map((o) => <option key={o}>{o}</option>)}</select>
                ) : field.type === 'yesno' ? (
                  <select className={inputClass} value={value} onChange={(e) => set(e.target.value)}><option value="">Not known</option><option value="yes">Yes</option><option value="no">No</option></select>
                ) : (
                  <input className={inputClass} type={field.type === 'date' ? 'date' : 'text'} inputMode={field.type === 'number' ? 'decimal' : undefined} value={value} onChange={(e) => set(e.target.value)} />
                )}
              </Field>
            );
          })}
          <div className="sm:col-span-2"><Button type="submit" variant="main" busy={actions.busy === 'save'}>Save</Button></div>
        </form>
      ) : (
        <dl className="grid gap-x-6 gap-y-2.5 text-small sm:grid-cols-2">
          {claim.customFields.map((field) => <div key={field.key} className="min-w-0"><dt className="text-caption text-muted">{field.label}</dt><dd className="break-words font-medium">{show(field)}</dd></div>)}
        </dl>
      )}
    </Sheet>
  );
}
