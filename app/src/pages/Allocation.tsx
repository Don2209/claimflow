import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api, can, type ClaimRow, type Role } from '../api';
import { Empty, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Rules = {
  enabled: boolean; strategy: 'least_loaded' | 'round_robin'; maxOpen: number; useSkills: boolean; highComplexityRoles: string[];
  teamByClass: Record<string, string>; valueMedium: number; valueHigh: number; hardClasses: string[]; requireComplete: boolean;
};
type Worker = {
  id: string; name: string; title: string; role: string | null; teamId: string | null; available: boolean; capacity: number; skills: string[];
  open: number; load: number; byComplexity: Record<string, number>;
};
type Board = { rules: Rules; people: Worker[]; waiting: ClaimRow[]; teams: { id: string; name: string }[] };
const level: Record<string, string> = { low: 'Simple', medium: 'Medium', high: 'Hard' };
const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((item) => item !== id));

/** Who has what, what is waiting, and the rules that share it out. Allocation by rule, with a person able to override any of it. */
export function Allocation() {
  const { user, meta } = useOutletContext<ShellContext>();
  const { words } = meta.industry;
  const { data, error, reload } = useLoad(() => api<Board>('/allocation'));
  const actions = useActions();
  const canAssign = can(user, 'allocation.assign');

  const allocate = async (row: ClaimRow, body: { userId: string | null; auto?: boolean }, name: string) => {
    const waiting = ['intake', 'validating'].includes(row.status);
    let reason = '';
    if (waiting && body.userId !== null) {
      reason = window.prompt(`${row.ref} is still waiting on documents. Why should it be allocated now?`) ?? '';
      if (!reason.trim()) return;
    }
    const ok = await actions.run(row.id, () => api(`/claims/${row.id}/assign`, { body: { ...body, reason, override: waiting } }), body.auto ? `${row.ref} allocated by the rules.` : `${row.ref} given to ${name}.`);
    if (ok) await reload();
  };

  if (error) return <><PageTitle title="Allocation" /><Notice tone="danger">{error}</Notice></>;
  if (!data) return <><PageTitle title="Allocation" /><Loading /></>;
  const receivers = data.people;
  const teamName = new Map(data.teams.map((team) => [team.id, team.name]));
  const heaviest = Math.max(1, ...receivers.map((person) => person.load / (person.capacity || 1)));

  return (
    <>
      <PageTitle title="Allocation" />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">
        {data.rules.enabled
          ? `${words.File}s are shared out automatically once they are complete, by ${data.rules.strategy === 'round_robin' ? 'taking turns' : 'giving each to whoever has the lightest load'}. Replies and extra documents never count as new work.`
          : `Automatic allocation is off, so ${words.files} are given out by hand. Turn it on below to share them out by workload and specialisation.`}
      </p>
      {actions.messages}

      <h2 className="mb-2 text-h3 font-semibold">Workload</h2>
      {!receivers.length ? <Notice>Nobody can receive {words.files} yet. Give a user type the “Can be allocated files” permission on the User types page.</Notice> : (
        <div className="mb-8 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {receivers.map((person) => (
            <div key={person.id} className={`rounded-md border border-line bg-surface p-4 ${person.available ? '' : 'opacity-60'}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">{person.name}</p>
                  <p className="truncate text-caption text-muted">{[person.title || person.role, person.teamId && teamName.get(person.teamId)].filter(Boolean).join(' · ')}</p>
                </div>
                {!person.available && <Tag>Away</Tag>}
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-line" aria-hidden="true">
                <div className="h-full rounded-full bg-fg" style={{ width: `${Math.round((person.load / (person.capacity || 1) / heaviest) * 100)}%` }} />
              </div>
              <p className="mt-2 text-caption">
                <strong>{person.open}</strong> open · {person.load} points{person.capacity !== 1 ? ` · capacity ×${person.capacity}` : ''}
                {data.rules.maxOpen ? ` · limit ${data.rules.maxOpen}` : ''}
              </p>
              <p className="mt-1 flex flex-wrap gap-1 text-caption">
                {(['high', 'medium', 'low'] as const).filter((key) => person.byComplexity[key]).map((key) => <Tag key={key}>{person.byComplexity[key]} {level[key].toLowerCase()}</Tag>)}
                {person.skills.length > 0 && <span className="text-muted">Specialises in {person.skills.map((id) => meta.classes.find((cls) => cls.id === id)?.name ?? id).join(', ')}</span>}
              </p>
            </div>
          ))}
        </div>
      )}

      <h2 className="mb-2 text-h3 font-semibold">Waiting for someone</h2>
      {!data.waiting.length ? <div className="mb-8"><Empty title="Nothing waiting.">Every {words.file} has someone on it.</Empty></div> : (
        <div className="mb-8 overflow-x-auto rounded-md border border-line bg-surface">
          <table className="w-full min-w-[760px] text-left text-small">
            <thead className="border-b border-line text-caption text-muted">
              <tr><th className="px-4 py-2.5 font-semibold">{words.File}</th><th className="px-4 py-2.5 font-semibold">State</th><th className="px-4 py-2.5 font-semibold">Difficulty</th>{canAssign && <th className="px-4 py-2.5 font-semibold">Give to</th>}</tr>
            </thead>
            <tbody>
              {data.waiting.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3">
                    <Link className="font-semibold underline" to={`/claims/${row.id}`}>{row.ref}</Link>
                    <span className="block text-caption text-muted">{row.claimantName || 'No name yet'}{row.className ? ` · ${row.className}` : ''}</span>
                  </td>
                  <td className="px-4 py-3"><Tag strong={row.status === 'ready'}>{row.statusLabel}</Tag>{row.missing.length > 0 && <span className="block text-caption text-muted">Missing {row.missing.length}</span>}</td>
                  <td className="px-4 py-3">{level[row.complexity] ?? row.complexity}</td>
                  {canAssign && (
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <select aria-label={`Give ${row.ref} to`} className={`${inputClass} w-auto min-w-40`} value="" disabled={actions.busy === row.id}
                          onChange={(e) => { const person = receivers.find((p) => p.id === e.target.value); if (person) void allocate(row, { userId: person.id }, person.name); }}>
                          <option value="">Choose a person</option>
                          {receivers.map((person) => <option key={person.id} value={person.id}>{person.name} ({person.open} open){person.available ? '' : ' · away'}</option>)}
                        </select>
                        {row.status === 'ready' && <Button busy={actions.busy === row.id} onClick={() => void allocate(row, { userId: null, auto: true }, '')}>Use the rules</Button>}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {can(user, 'allocation.rules') && <RulesEditor initial={data.rules} teams={data.teams} onSaved={reload} />}
    </>
  );
}

function RulesEditor({ initial, teams, onSaved }: { initial: Rules; teams: { id: string; name: string }[]; onSaved: () => Promise<unknown> }) {
  const { meta } = useOutletContext<ShellContext>();
  const { words } = meta.industry;
  const [rules, setRules] = useState(initial);
  const [roles, setRoles] = useState<Role[]>([]);
  const actions = useActions();
  useEffect(() => {
    void api<Role[]>('/roles').then(setRoles).catch(() => setRoles([]));
  }, []);
  const set = (patch: Partial<Rules>) => setRules((current) => ({ ...current, ...patch }));
  const save = () => actions.run('rules', async () => {
    await api('/allocation/rules', { method: 'PUT', body: rules });
    await onSaved();
  }, 'Allocation rules saved.');

  return (
    <Sheet title="Allocation rules">
      {actions.messages}
      <div className="grid gap-5">
        <label className="flex items-start gap-2 text-small">
          <input type="checkbox" className="mt-1" checked={rules.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <span className="font-semibold">Allocate automatically<span className="block text-caption font-normal text-muted">When a {words.file} is ready, ClaimsFlow gives it to the best person. Team leaders can still move it.</span></span>
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How to choose">
            <select className={inputClass} value={rules.strategy} onChange={(e) => set({ strategy: e.target.value as Rules['strategy'] })}>
              <option value="least_loaded">Lightest workload first (weighted by difficulty and capacity)</option>
              <option value="round_robin">Take turns</option>
            </select>
          </Field>
          <Field label="Open files per person at most" hint="0 means no limit.">
            <input className={inputClass} type="number" min={0} value={rules.maxOpen} onChange={(e) => set({ maxOpen: Number(e.target.value) })} />
          </Field>
        </div>
        <label className="flex items-start gap-2 text-small">
          <input type="checkbox" className="mt-1" checked={rules.requireComplete} onChange={(e) => set({ requireComplete: e.target.checked })} />
          <span className="font-semibold">Only allocate complete {words.files}<span className="block text-caption font-normal text-muted">A {words.file} still missing required documents waits in Validation. Giving one out early needs a written reason.</span></span>
        </label>
        <label className="flex items-start gap-2 text-small">
          <input type="checkbox" className="mt-1" checked={rules.useSkills} onChange={(e) => set({ useSkills: e.target.checked })} />
          <span className="font-semibold">Match specialisations<span className="block text-caption font-normal text-muted">Give each {words.kind} to people who list it under their skills on the People page. People with no skills listed take anything.</span></span>
        </label>

        <fieldset>
          <legend className="mb-1 text-small font-semibold">Difficulty</legend>
          <p className="mb-2 text-caption text-muted">Hard {words.files} count three points of workload, medium two and simple one. Attention flags and many documents also raise difficulty.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={`Medium from ${words.value.toLowerCase()} of`}><input className={inputClass} type="number" min={0} value={rules.valueMedium} onChange={(e) => set({ valueMedium: Number(e.target.value) })} /></Field>
            <Field label={`Hard from ${words.value.toLowerCase()} of`}><input className={inputClass} type="number" min={0} value={rules.valueHigh} onChange={(e) => set({ valueHigh: Number(e.target.value) })} /></Field>
          </div>
          {meta.classes.length > 0 && (
            <div className="mt-3">
              <p className="mb-1 text-caption font-semibold">Always hard</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {meta.classes.map((cls) => (
                  <label key={cls.id} className="flex items-center gap-1.5 text-small"><input type="checkbox" checked={rules.hardClasses.includes(cls.id)} onChange={(e) => set({ hardClasses: toggle(rules.hardClasses, cls.id, e.target.checked) })} /> {cls.name}</label>
                ))}
              </div>
            </div>
          )}
          {roles.some((role) => role.key !== 'owner' && role.permissions.includes('files.receive')) && (
            <div className="mt-3">
              <p className="mb-1 text-caption font-semibold">Only these user types take hard {words.files} <span className="font-normal text-muted">(none ticked means anyone)</span></p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {roles.filter((role) => role.key !== 'owner' && role.permissions.includes('files.receive')).map((role) => (
                  <label key={role.id} className="flex items-center gap-1.5 text-small"><input type="checkbox" checked={rules.highComplexityRoles.includes(role.id)} onChange={(e) => set({ highComplexityRoles: toggle(rules.highComplexityRoles, role.id, e.target.checked) })} /> {role.name}</label>
                ))}
              </div>
            </div>
          )}
        </fieldset>

        {teams.length > 0 && meta.classes.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-small font-semibold">Send each {words.kind} to a team</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {meta.classes.map((cls) => (
                <label key={cls.id} className="flex items-center justify-between gap-3 text-small">
                  <span>{cls.name}</span>
                  <select className={`${inputClass} w-48`} value={rules.teamByClass[cls.id] ?? ''} onChange={(e) => {
                    const next = { ...rules.teamByClass };
                    if (e.target.value) next[cls.id] = e.target.value; else delete next[cls.id];
                    set({ teamByClass: next });
                  }}>
                    <option value="">Any team</option>
                    {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div><Button variant="main" busy={actions.busy === 'rules'} onClick={() => void save()}>Save rules</Button></div>
      </div>
    </Sheet>
  );
}
