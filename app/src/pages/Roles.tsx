import { useState, type FormEvent } from 'react';
import { Lock, Plus } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, can, type Catalogue, type Role } from '../api';
import { Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Draft = { id?: string; name: string; description: string; permissions: string[]; scope: Role['scope']; classes: string[]; hidden: string[]; limit: number | null };
type Preview = { scope: string; openFiles: number | null; can: string[]; hidden: string[] };
const blank: Draft = { name: '', description: '', permissions: ['files.view'], scope: 'own', classes: [], hidden: [], limit: 0 };
const rank = { own: 0, team: 1, all: 2 };

/**
 * Managers define the kinds of user their organisation has, and exactly what each may do and see: actions, which files,
 * which file types, and which sensitive details are hidden. Nobody can build a type with more than they have themselves.
 */
export function Roles() {
  const { user, meta } = useOutletContext<ShellContext>();
  const { data, error, reload } = useLoad(async () => {
    const [roles, catalogue] = await Promise.all([api<Role[]>('/roles'), api<Catalogue>('/permissions')]);
    return { roles, catalogue };
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<{ id: string; data: Preview } | null>(null);
  const actions = useActions();
  if (!can(user, 'roles.manage')) return <Notice tone="danger">You do not have access to this page.</Notice>;
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const { roles, catalogue } = data;
  const mine = (permission: string) => user.isOwner || user.permissions.includes(permission);
  const set = (patch: Partial<Draft>) => draft && setDraft({ ...draft, ...patch });
  const toggle = (list: string[], value: string, on: boolean) => (on ? [...new Set([...list, value])] : list.filter((item) => item !== value));

  const open = (role: Role) => setDraft({ id: role.id, name: role.name, description: role.description, permissions: role.permissions, scope: role.scope, classes: role.classes, hidden: role.hidden, limit: role.limit });
  const copy = (role: Role) => setDraft({ name: `${role.name} (copy)`, description: role.description, permissions: role.permissions.filter(mine), scope: rank[role.scope] > rank[user.scope] && !user.isOwner ? user.scope : role.scope, classes: role.classes, hidden: [...new Set([...role.hidden, ...user.hiddenFields])], limit: user.approvalLimit === null ? role.limit : Math.min(role.limit ?? Infinity, user.approvalLimit) });
  const showPreview = (role: Role) => void actions.run(`p${role.id}`, async () => setPreview({ id: role.id, data: await api<Preview>(`/roles/${role.id}/preview`) }));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    const body = { name: draft.name, description: draft.description, permissions: draft.permissions, scope: draft.scope, classes: draft.classes, hidden: draft.hidden, limit: draft.limit };
    const ok = await actions.run('save', () => (draft.id ? api(`/roles/${draft.id}`, { method: 'PUT', body }) : api('/roles', { body })), draft.id ? `${draft.name} saved. It applies to everyone with it straight away.` : `${draft.name} created.`);
    if (ok) {
      setDraft(null);
      await reload();
    }
  }

  return (
    <>
      <PageTitle title="User types">
        <Button variant="main" onClick={() => setDraft({ ...blank, hidden: [...user.hiddenFields] })}><Plus className="size-4" aria-hidden="true" /> New user type</Button>
      </PageTitle>
      {actions.messages}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <ul className="grid gap-2">
          {roles.map((role) => (
            <li key={role.id}>
              <Sheet className={cn(draft?.id === role.id && 'outline outline-2 outline-fg')}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="font-display text-[1.25rem] font-extrabold leading-tight">{role.name} {role.isSystem && <Tag>Built in</Tag>}</h2>
                    <p className="mt-1 text-caption text-muted">{role.description || 'No description.'}</p>
                    <p className="mt-2 flex flex-wrap gap-1.5 text-caption">
                      <Tag>{role.members} {role.members === 1 ? 'person' : 'people'}</Tag>
                      <Tag>{role.key === 'owner' ? 'Everything' : `${role.permissions.length} permissions`}</Tag>
                      <Tag>{{ own: 'Own files', team: 'Team files', all: 'All files' }[role.scope]}</Tag>
                      {role.classes.length > 0 && <Tag>{role.classes.length} file types</Tag>}
                      {role.hidden.length > 0 && <Tag>{role.hidden.length} details hidden</Tag>}
                      {role.permissions.includes('decisions.make') && <Tag>{role.limit === null ? 'Decides any amount' : `Decides up to ${role.limit.toLocaleString()}`}</Tag>}
                    </p>
                  </div>
                  <span className="flex flex-wrap gap-1.5">
                    {role.editable ? <Button onClick={() => open(role)}>Change</Button> : <span className="inline-flex items-center gap-1 text-caption text-muted"><Lock className="size-3.5" aria-hidden="true" />{role.key === 'owner' ? 'Always everything' : 'Locked'}</span>}
                    <Button onClick={() => copy(role)}>Copy</Button>
                    <Button busy={actions.busy === `p${role.id}`} onClick={() => showPreview(role)}>Preview</Button>
                  </span>
                </div>
                {preview?.id === role.id && (
                  <div className="mt-3 rounded-md border border-line p-3 text-caption">
                    <p><strong>Sees:</strong> {preview.data.scope}{preview.data.openFiles !== null ? ` (${preview.data.openFiles} open files today)` : ''}.</p>
                    <p className="mt-1"><strong>Can:</strong> {preview.data.can.join('; ') || 'Nothing yet.'}</p>
                    {preview.data.hidden.length > 0 && <p className="mt-1"><strong>Hidden from them:</strong> {preview.data.hidden.join('; ')}.</p>}
                  </div>
                )}
                {role.editable && !role.isSystem && role.members === 0 && (
                  <button type="button" className="mt-2 text-caption text-danger underline" onClick={() => window.confirm(`Delete ${role.name}?`) && void actions.run('del', () => api(`/roles/${role.id}`, { method: 'DELETE' }), 'User type deleted.').then(reload)}>Delete</button>
                )}
              </Sheet>
            </li>
          ))}
        </ul>

        {draft ? (
          <Sheet title={draft.id ? `Change ${draft.name}` : 'New user type'} aside={<Button onClick={() => setDraft(null)}>Close</Button>} className="xl:sticky xl:top-6">
            <form onSubmit={save} className="grid gap-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Name"><input required minLength={2} maxLength={60} className={inputClass} value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder="Such as Senior negotiator" /></Field>
                <Field label="What they do"><input maxLength={300} className={inputClass} value={draft.description} onChange={(e) => set({ description: e.target.value })} /></Field>
              </div>

              <fieldset className="grid gap-2">
                <legend className="mb-1 text-caption font-semibold">Which files they see</legend>
                {catalogue.scopes.map((scope) => {
                  const allowed = user.isOwner || rank[scope.id] <= rank[user.scope];
                  return (
                    <label key={scope.id} className={cn('flex items-center gap-2 text-small', !allowed && 'text-muted')}>
                      <input type="radio" name="scope" disabled={!allowed} checked={draft.scope === scope.id} onChange={() => set({ scope: scope.id })} />
                      {scope.label}{!allowed && ' (wider than yours)'}
                    </label>
                  );
                })}
              </fieldset>

              <fieldset>
                <legend className="mb-1 text-caption font-semibold">Only these {meta.industry.words.kind.toLowerCase()}s</legend>
                <p className="mb-2 text-caption text-muted">Leave all unticked for every type.</p>
                <div className="grid gap-1 sm:grid-cols-2">
                  {meta.classes.map((cls) => (
                    <label key={cls.id} className="flex items-center gap-2 text-small">
                      <input type="checkbox" checked={draft.classes.includes(cls.id)} onChange={(e) => set({ classes: toggle(draft.classes, cls.id, e.target.checked) })} /> {cls.name}
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset>
                <legend className="mb-2 text-caption font-semibold">What they can do</legend>
                <div className="grid gap-3 md:grid-cols-2">
                  {catalogue.groups.map((group) => (
                    <div key={group.id} className="rounded-md border border-line p-3">
                      <p className="mb-1.5 text-caption font-bold uppercase tracking-wide">{group.label}</p>
                      {group.permissions.map((permission) => {
                        const allowed = mine(permission.id);
                        return (
                          <label key={permission.id} className={cn('flex items-start gap-2 py-0.5 text-small', !allowed && 'text-muted')} title={allowed ? undefined : 'You do not have this yourself, so you cannot give it.'}>
                            <input type="checkbox" className="mt-1" disabled={!allowed} checked={draft.permissions.includes(permission.id)} onChange={(e) => set({ permissions: toggle(draft.permissions, permission.id, e.target.checked) })} />
                            <span>{permission.label}{!allowed && <Lock className="ml-1 inline size-3" aria-label="Locked" />}</span>
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </fieldset>

              <fieldset>
                <legend className="mb-1 text-caption font-semibold">Hide these details</legend>
                <p className="mb-2 text-caption text-muted">Hidden on the server, so they never reach the person's screen or exports.</p>
                <div className="grid gap-1 sm:grid-cols-2">
                  {catalogue.sensitive.map((field) => {
                    const forced = user.hiddenFields.includes(field.id);
                    return (
                      <label key={field.id} className="flex items-center gap-2 text-small">
                        <input type="checkbox" disabled={forced} checked={forced || draft.hidden.includes(field.id)} onChange={(e) => set({ hidden: toggle(draft.hidden, field.id, e.target.checked) })} /> {field.label}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              {(draft.permissions.includes('decisions.make') || draft.permissions.includes('decisions.approve')) && (
                <fieldset>
                  <legend className="mb-1 text-caption font-semibold">Approval limit</legend>
                  <p className="mb-2 text-caption text-muted">
                    The largest {meta.industry.words.value.toLowerCase()} they may decide alone. Above it, the decision waits for someone whose limit covers it.
                    {user.approvalLimit !== null && ` You can give up to ${user.approvalLimit.toLocaleString()}.`}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <input aria-label="Approval limit" type="number" min={0} max={user.approvalLimit ?? undefined} className={cn(inputClass, 'w-48')} disabled={draft.limit === null}
                      value={draft.limit ?? ''} onChange={(e) => set({ limit: Number(e.target.value) })} />
                    {user.approvalLimit === null && (
                      <label className="flex items-center gap-2 text-small">
                        <input type="checkbox" checked={draft.limit === null} onChange={(e) => set({ limit: e.target.checked ? null : 0 })} /> No limit
                      </label>
                    )}
                  </div>
                </fieldset>
              )}
              <div><Button type="submit" variant="main" busy={actions.busy === 'save'}>{draft.id ? 'Save user type' : 'Create user type'}</Button></div>
            </form>
          </Sheet>
        ) : (
          <Sheet title="How user types work">
            <ul className="grid list-disc gap-2 pl-5 text-small">
              <li>Each person has one user type. It decides what they can do, which files they see, and which details are hidden from them.</li>
              <li>You can only give what you have yourself: locked boxes are permissions you do not hold.</li>
              <li>Changes apply to everyone with that type straight away, and are written to the audit trail.</li>
              <li>The Owner type always has everything. There is always at least one Owner.</li>
            </ul>
          </Sheet>
        )}
      </div>
    </>
  );
}
