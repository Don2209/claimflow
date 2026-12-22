import { useMemo, useState, type FormEvent } from 'react';
import { Search, UserPlus } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, can, type Person, type Role, type Team } from '../api';
import { CopyLink, Tabs, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, formatDate, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Data = { people: Person[]; roles: Role[]; teams: Team[] };

/** Everyone in the organisation, the teams they sit in and who they report to. Managers add and look after the people below them. */
export function People() {
  const { user, meta } = useOutletContext<ShellContext>();
  const { data, error, reload } = useLoad<Data>(async () => {
    const [people, roles, teams] = await Promise.all([
      can(user, 'users.manage') ? api<Person[]>('/users') : Promise.resolve([]),
      api<Role[]>('/roles').catch(() => []),
      api<Team[]>('/teams').catch(() => []),
    ]);
    return { people, roles, teams };
  });
  const [tab, setTab] = useState<'people' | 'teams'>(can(user, 'users.manage') ? 'people' : 'teams');
  const actions = useActions();
  if (!can(user, 'users.manage', 'teams.manage')) return <Notice tone="danger">You do not have access to this page.</Notice>;
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;

  return (
    <>
      <PageTitle title="People and teams" />
      {actions.messages}
      <Tabs label="Show" value={tab} onChange={setTab} options={[...(can(user, 'users.manage') ? [['people', `People (${data.people.filter((p) => p.active).length})`] as ['people', string]] : []), ['teams', `Teams (${data.teams.length})`]]} />
      {tab === 'people'
        ? <PeopleList data={data} reload={reload} actions={actions} classes={meta.classes} />
        : <Teams data={data} reload={reload} actions={actions} canEdit={can(user, 'teams.manage')} />}
    </>
  );
}

type Actions = ReturnType<typeof useActions>;

function PeopleList({ data, reload, actions, classes }: { data: Data; reload: () => Promise<void>; actions: Actions; classes: { id: string; name: string }[] }) {
  const [q, setQ] = useState('');
  const [team, setTeam] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Person | 'new' | null>(null);
  const [invite, setInvite] = useState<{ name: string; link: string; emailed: boolean } | null>(null);
  const names = useMemo(() => new Map(data.people.map((p) => [p.id, p.name])), [data.people]);
  const teamNames = useMemo(() => new Map(data.teams.map((t) => [t.id, t.name])), [data.teams]);
  const shown = data.people
    .filter((p) => showInactive || p.active)
    .filter((p) => !team || p.teamId === team)
    .filter((p) => !q || `${p.name} ${p.email} ${p.role} ${p.title}`.toLowerCase().includes(q.toLowerCase()));

  const newLink = (person: Person) => void actions.run(person.id, async () => {
    const res = await api<{ inviteLink: string; invitationEmailed: boolean }>(`/users/${person.id}/invite`, { method: 'POST' });
    setInvite({ name: person.name, link: res.inviteLink, emailed: res.invitationEmailed });
  });

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="grid gap-3">
        {invite && (
          <Notice tone="ok">
            <span className="block">{invite.emailed ? `A sign-in link was emailed to ${invite.name}.` : `Send ${invite.name} this one-time link to choose a password. It works for 7 days.`}</span>
            <span className="mt-2 block"><CopyLink link={invite.link} /></span>
          </Notice>
        )}
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="relative md:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
            <input aria-label="Search people" className={cn(inputClass, 'pl-9')} placeholder="Name, email or type" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <select aria-label="Team" className={cn(inputClass, 'md:w-56')} value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="">Every team</option>
            {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <label className="flex items-center gap-2 text-caption"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show removed</label>
          <Button variant="main" className="md:ml-auto" onClick={() => setEditing('new')}><UserPlus className="size-4" aria-hidden="true" /> Add a person</Button>
        </div>
        <Sheet>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-small">
              <thead className="text-caption text-muted">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-semibold">Person</th>
                  <th className="py-2 pr-3 font-semibold">User type</th>
                  <th className="py-2 pr-3 font-semibold">Team</th>
                  <th className="py-2 pr-3 font-semibold">Reports to</th>
                  <th className="py-2 pr-3 font-semibold">Last signed in</th>
                  <th className="py-2 font-semibold"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {shown.map((person) => (
                  <tr key={person.id} className={cn(!person.active && 'text-muted')}>
                    <td className="py-2.5 pr-3">
                      <span className="block font-semibold">{person.name}{person.isMe && <span className="font-normal text-muted"> (you)</span>}</span>
                      <span className="block text-caption text-muted">{person.email}{person.title ? ` · ${person.title}` : ''}</span>
                    </td>
                    <td className="py-2.5 pr-3">{person.role || '—'} {!person.active && <Tag>Removed</Tag>} {person.active && !person.available && <Tag>Away</Tag>}</td>
                    <td className="py-2.5 pr-3">{person.teamId ? teamNames.get(person.teamId) : '—'}</td>
                    <td className="py-2.5 pr-3">{person.managerId ? names.get(person.managerId) : '—'}</td>
                    <td className="py-2.5 pr-3 text-caption">{person.lastLoginAt ? formatDate(person.lastLoginAt) : person.mustChangePassword ? 'Invited, not yet signed in' : 'Never'}</td>
                    <td className="py-2.5 text-right">
                      {person.manageable && (
                        <span className="inline-flex gap-1.5">
                          <Button onClick={() => setEditing(person)}>Change</Button>
                          <Button busy={actions.busy === person.id} onClick={() => newLink(person)}>New link</Button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!shown.length && <p className="py-6 text-center text-small text-muted">Nobody matches that.</p>}
        </Sheet>
      </div>
      {editing && (
        <PersonForm
          key={editing === 'new' ? 'new' : editing.id}
          person={editing === 'new' ? null : editing}
          data={data}
          classes={classes}
          actions={actions}
          onClose={() => setEditing(null)}
          onSaved={async (created) => {
            if (created?.inviteLink) setInvite({ name: created.name, link: created.inviteLink, emailed: created.invitationEmailed });
            setEditing(null);
            await reload();
          }}
        />
      )}
    </div>
  );
}

type Created = Person & { inviteLink: string | null; invitationEmailed: boolean };

function PersonForm({ person, data, classes, actions, onClose, onSaved }: {
  person: Person | null; data: Data; classes: { id: string; name: string }[]; actions: Actions; onClose: () => void; onSaved: (created?: Created) => Promise<void>;
}) {
  const grantable = data.roles.filter((role) => role.grantable);
  const [form, setForm] = useState({
    name: person?.name ?? '', email: person?.email ?? '', roleId: person?.roleId ?? grantable.find((r) => r.key === 'officer')?.id ?? grantable[0]?.id ?? '',
    teamId: person?.teamId ?? '', managerId: person?.managerId ?? '', title: person?.title ?? '', skills: person?.skills ?? [], capacity: person?.capacity ?? 1,
    available: person?.available ?? true,
  });
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const role = data.roles.find((r) => r.id === form.roleId);
  const receives = role?.permissions.includes('files.receive') || role?.key === 'owner';

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { ...form, teamId: form.teamId || null, managerId: form.managerId || null };
    let created: Created | undefined;
    const ok = await actions.run('save', async () => {
      if (person) {
        const change: Partial<typeof body> = { ...body };
        delete change.email;
        await api(`/users/${person.id}`, { method: 'PATCH', body: change });
      } else {
        created = await api<Created>('/users', { body });
      }
    }, person ? `${form.name} has been updated.` : `${form.name} has been added.`);
    if (ok) await onSaved(created);
  }

  return (
    <Sheet title={person ? `Change ${person.name}` : 'Add a person'} aside={<Button onClick={onClose}>Close</Button>} className="xl:sticky xl:top-6">
      <form onSubmit={save} className="grid gap-3">
        <Field label="Name"><input required className={inputClass} value={form.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        {!person && <Field label="Work email" hint="They get a one-time link to choose their own password."><input required type="email" className={inputClass} value={form.email} onChange={(e) => set({ email: e.target.value })} /></Field>}
        <Field label="User type" hint={role?.description}>
          <select required className={inputClass} value={form.roleId} onChange={(e) => set({ roleId: e.target.value })}>
            {data.roles.map((r) => <option key={r.id} value={r.id} disabled={!r.grantable}>{r.name}{r.grantable ? '' : ' (more access than yours)'}</option>)}
          </select>
        </Field>
        <Field label="Job title" hint="Shown beside their name, such as Senior negotiator."><input className={inputClass} value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Team">
            <select className={inputClass} value={form.teamId} onChange={(e) => set({ teamId: e.target.value })}>
              <option value="">No team</option>
              {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </Field>
          <Field label="Reports to">
            <select className={inputClass} value={form.managerId} onChange={(e) => set({ managerId: e.target.value })}>
              <option value="">Nobody</option>
              {data.people.filter((p) => p.active && p.id !== person?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
        </div>
        {receives && (
          <fieldset className="grid gap-2 rounded-md border border-line p-3">
            <legend className="px-1 text-caption font-semibold">For allocation</legend>
            <Field label="Specialises in" hint="Files of these types go to them first. Leave all unticked to take any type.">
              <span className="grid max-h-40 gap-1 overflow-y-auto">
                {classes.map((cls) => (
                  <label key={cls.id} className="flex items-center gap-2 text-small">
                    <input type="checkbox" checked={form.skills.includes(cls.id)} onChange={(e) => set({ skills: e.target.checked ? [...form.skills, cls.id] : form.skills.filter((id) => id !== cls.id) })} />
                    {cls.name}
                  </label>
                ))}
              </span>
            </Field>
            <Field label="Capacity" hint="1 is a normal load. 0.5 takes half as much, 2 takes twice as much.">
              <input type="number" min={0.1} max={10} step={0.1} className={inputClass} value={form.capacity} onChange={(e) => set({ capacity: Number(e.target.value) })} />
            </Field>
            <label className="flex items-center gap-2 text-small"><input type="checkbox" checked={form.available} onChange={(e) => set({ available: e.target.checked })} /> Available for new files</label>
          </fieldset>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="main" busy={actions.busy === 'save'}>{person ? 'Save' : 'Add and send link'}</Button>
          {person && (
            <Button variant={person.active ? 'danger' : 'quiet'} onClick={() => void actions.run('active', () => api(`/users/${person.id}`, { method: 'PATCH', body: { active: !person.active } }), person.active ? `${person.name} can no longer sign in. Their open files went back for allocation.` : `${person.name} can sign in again.`).then(async (ok) => { if (ok) await onSaved(); })}>
              {person.active ? 'Remove access' : 'Restore access'}
            </Button>
          )}
        </div>
      </form>
    </Sheet>
  );
}

function Teams({ data, reload, actions, canEdit }: { data: Data; reload: () => Promise<void>; actions: Actions; canEdit: boolean }) {
  const [form, setForm] = useState<{ id?: string; name: string; parentId: string; leadId: string }>({ name: '', parentId: '', leadId: '' });
  const names = new Map(data.people.map((p) => [p.id, p.name]));
  const children = (parent: string | null): Team[] => data.teams.filter((t) => (t.parentId ?? null) === parent);
  const tree = (parent: string | null, depth: number): React.ReactNode => children(parent).map((team) => (
    <li key={team.id}>
      <div className="flex flex-wrap items-center justify-between gap-2 py-2" style={{ paddingLeft: `${depth * 1.25}rem` }}>
        <span>
          <span className="block font-semibold">{depth ? '└ ' : ''}{team.name}</span>
          <span className="block text-caption text-muted">{team.members} {team.members === 1 ? 'person' : 'people'}{team.leadId ? ` · Led by ${names.get(team.leadId) ?? 'someone'}` : ''}</span>
        </span>
        {canEdit && (
          <span className="flex gap-1.5">
            <Button onClick={() => setForm({ id: team.id, name: team.name, parentId: team.parentId ?? '', leadId: team.leadId ?? '' })}>Change</Button>
            <Button variant="danger" onClick={() => window.confirm(`Delete ${team.name}? Its people stay, without a team.`) && void actions.run('del', () => api(`/teams/${team.id}`, { method: 'DELETE' }), 'Team deleted.').then(reload)}>Delete</Button>
          </span>
        )}
      </div>
      <ul>{tree(team.id, depth + 1)}</ul>
    </li>
  ));
  async function save(event: FormEvent) {
    event.preventDefault();
    const body = { name: form.name, parentId: form.parentId || null, leadId: form.leadId || null };
    const ok = await actions.run('team', () => (form.id ? api(`/teams/${form.id}`, { method: 'PUT', body }) : api('/teams', { body })), form.id ? 'Team updated.' : 'Team created.');
    if (ok) {
      setForm({ name: '', parentId: '', leadId: '' });
      await reload();
    }
  }
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
      <Sheet title="Teams" aside={<span className="text-caption text-muted">Teams can sit inside teams, such as branches and units.</span>}>
        {data.teams.length ? <ul className="divide-y divide-line">{tree(null, 0)}</ul> : <p className="py-6 text-center text-small text-muted">No teams yet. Managers who see only their team see the files of their team and the teams under it.</p>}
      </Sheet>
      {canEdit && (
        <Sheet title={form.id ? 'Change team' : 'New team'}>
          <form onSubmit={save} className="grid gap-3">
            <Field label="Name"><input required minLength={2} className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Sits under">
              <select className={inputClass} value={form.parentId} onChange={(e) => setForm({ ...form, parentId: e.target.value })}>
                <option value="">Nothing: a top-level team</option>
                {data.teams.filter((t) => t.id !== form.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </Field>
            <Field label="Led by" hint="The leader joins this team.">
              <select className={inputClass} value={form.leadId} onChange={(e) => setForm({ ...form, leadId: e.target.value })}>
                <option value="">Nobody yet</option>
                {data.people.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <div className="flex gap-2">
              <Button type="submit" variant="main" busy={actions.busy === 'team'}>{form.id ? 'Save' : 'Create team'}</Button>
              {form.id && <Button onClick={() => setForm({ name: '', parentId: '', leadId: '' })}>Cancel</Button>}
            </div>
          </form>
        </Sheet>
      )}
    </div>
  );
}
