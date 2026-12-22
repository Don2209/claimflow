import { useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router-dom';
import { api, type Plan } from '../api';
import { CopyLink, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Field, formatDate, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Organisation = { id: string; name: string; code: string; industry: string; status: string; people: number; openFiles: number; createdAt: string; isMine: boolean };
const blank = { name: '', code: '', industry: 'insurance', ownerName: '', ownerEmail: '', planId: '' };

/** For the people who run ClaimsFlow: each client company is walled off from the others, with its own people, rules, inbox and files. */
export function Organisations() {
  const { meta } = useOutletContext<ShellContext>();
  const { data, error, reload } = useLoad(() => api<Organisation[]>('/platform/organisations'));
  const planList = useLoad(() => api<{ plans: Plan[]; currency: string }>('/platform/plans'));
  const [form, setForm] = useState({ ...blank, industry: meta.industries[0]?.id ?? 'insurance' });
  const [invite, setInvite] = useState<{ name: string; link: string; emailed: boolean } | null>(null);
  const actions = useActions();

  const create = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('create', async () => {
      const made = await api<{ code: string; inviteLink: string; emailed?: boolean }>('/platform/organisations', { body: { ...form, code: form.code.trim() || undefined, planId: form.planId || undefined } });
      setInvite({ name: form.name, link: made.inviteLink, emailed: Boolean(made.emailed) });
      setForm({ ...blank, industry: form.industry, planId: form.planId });
      await reload();
    }, `${form.name} created.`);
  };
  const setStatus = (org: Organisation, status: 'active' | 'suspended') => {
    if (status === 'suspended' && !window.confirm(`Suspend ${org.name}? Nobody there will be able to sign in until you reactivate it.`)) return;
    void actions.run(org.id, async () => {
      await api(`/platform/organisations/${org.id}`, { method: 'PATCH', body: { status } });
      await reload();
    }, status === 'active' ? `${org.name} reactivated.` : `${org.name} suspended.`);
  };

  return (
    <>
      <PageTitle title="Organisations" />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">Each organisation is walled off: its people, user types, inbox, checklists and files are never visible to another. Its Owner sets everything else up.</p>
      {actions.messages}
      {invite && (
        <Notice tone="ok">
          <span className="block font-semibold">Send this link to the Owner of {invite.name}.</span>
          <span className="mb-2 block">{invite.emailed ? 'It was also emailed to them.' : 'It works once, for 7 days, and lets them choose their own password.'}</span>
          <CopyLink link={invite.link} />
        </Notice>
      )}
      <div className="mt-4 grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div>
          {error ? <Notice tone="danger">{error}</Notice> : !data ? <Loading /> : (
            <div className="overflow-x-auto rounded-md border border-line bg-surface">
              <table className="w-full min-w-[640px] text-left text-small">
                <thead className="border-b border-line text-caption text-muted">
                  <tr><th className="px-4 py-2.5 font-semibold">Organisation</th><th className="px-4 py-2.5 font-semibold">Industry</th><th className="px-4 py-2.5 font-semibold">People</th><th className="px-4 py-2.5 font-semibold">Open files</th><th className="px-4 py-2.5" /></tr>
                </thead>
                <tbody>
                  {data.map((org) => (
                    <tr key={org.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">
                        <span className="font-semibold">{org.name}</span> <Tag>{org.code}</Tag> {org.status !== 'active' && <Tag strong>Suspended</Tag>}
                        <span className="block text-caption text-muted">Since {formatDate(org.createdAt)}{org.isMine ? ' · yours' : ''}</span>
                      </td>
                      <td className="px-4 py-3">{org.industry}</td>
                      <td className="px-4 py-3">{org.people}</td>
                      <td className="px-4 py-3">{org.openFiles}</td>
                      <td className="px-4 py-3 text-right">
                        {!org.isMine && (org.status === 'active'
                          ? <Button variant="danger" busy={actions.busy === org.id} onClick={() => setStatus(org, 'suspended')}>Suspend</Button>
                          : <Button busy={actions.busy === org.id} onClick={() => setStatus(org, 'active')}>Reactivate</Button>)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <Sheet title="Add an organisation">
          <form className="grid gap-3" onSubmit={create}>
            <Field label="Name"><input className={inputClass} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Short code" hint="2 to 6 letters. It starts every file reference, such as OMN-2026-00001. Left empty, it is made from the name.">
              <input className={inputClass} maxLength={6} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z]/g, '') })} />
            </Field>
            <Field label="Industry">
              <select className={inputClass} value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })}>
                {meta.industries.map((industry) => <option key={industry.id} value={industry.id}>{industry.name}</option>)}
              </select>
            </Field>
            <Field label="Plan" hint="The trial starts today. Change it any time on the Platform page.">
              <select className={inputClass} value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
                <option value="">Team (the usual)</option>
                {planList.data?.plans.filter((p) => p.active && !p.internal).map((p) => <option key={p.id} value={p.id}>{p.name} · {planList.data?.currency} {p.price.toLocaleString('en')} a month, {p.trialDays}-day trial</option>)}
              </select>
            </Field>
            <Field label="Owner's name"><input className={inputClass} required value={form.ownerName} onChange={(e) => setForm({ ...form, ownerName: e.target.value })} /></Field>
            <Field label="Owner's email"><input className={inputClass} required type="email" value={form.ownerEmail} onChange={(e) => setForm({ ...form, ownerEmail: e.target.value })} /></Field>
            <Button type="submit" variant="main" busy={actions.busy === 'create'}>Create and invite the Owner</Button>
          </form>
        </Sheet>
      </div>
    </>
  );
}
