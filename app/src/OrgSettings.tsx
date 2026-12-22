import { useEffect, useState, type ChangeEvent } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { api, type CustomField, type Meta } from './api';
import { useActions } from './parts';
import { Button, Field, inputClass, Loading, Sheet } from './ui';

type Deadlines = { enabled: boolean; defaultHours: number; byClass: Record<string, number>; workingDaysOnly: boolean; warnAt: number };

/** Turnaround targets per file type, shown to people in days. */
export function DeadlineSettings({ meta }: { meta: Meta }) {
  const [rules, setRules] = useState<Deadlines | null>(null);
  const actions = useActions();
  useEffect(() => { void api<Deadlines>('/settings/deadlines').then(setRules); }, []);
  if (!rules) return <Sheet title="Turnaround targets"><Loading /></Sheet>;
  const unit = rules.workingDaysOnly ? 8 : 24;
  const days = (hours: number) => Math.round((hours / unit) * 10) / 10;
  const hours = (value: string) => Math.max(0, Math.round(Number(value) * unit));
  const { words } = meta.industry;

  return (
    <Sheet title="Turnaround targets">
      {actions.messages}
      <p className="mb-3 text-small text-muted">Each {words.file} gets a due date when it opens. Its person is reminded when most of the time is used; when it runs out, they and their team leader are told, and it shows as overdue everywhere.</p>
      <div className="grid gap-4">
        <label className="flex items-center gap-2 text-small font-semibold"><input type="checkbox" checked={rules.enabled} onChange={(e) => setRules({ ...rules, enabled: e.target.checked })} /> Use turnaround targets</label>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={`Any ${words.kind.toLowerCase()} (${rules.workingDaysOnly ? 'working days' : 'days'})`}>
            <input type="number" min={0} step={0.5} className={inputClass} value={days(rules.defaultHours)} onChange={(e) => setRules({ ...rules, defaultHours: hours(e.target.value) })} />
          </Field>
          <Field label="Remind when this much is used">
            <select className={inputClass} value={rules.warnAt} onChange={(e) => setRules({ ...rules, warnAt: Number(e.target.value) })}>
              {[0.5, 0.75, 0.9].map((share) => <option key={share} value={share}>{share * 100}%</option>)}
            </select>
          </Field>
          <label className="flex items-center gap-2 self-end pb-2 text-small"><input type="checkbox" checked={rules.workingDaysOnly} onChange={(e) => setRules({ ...rules, workingDaysOnly: e.target.checked })} /> Count Monday to Friday only</label>
        </div>
        {meta.classes.length > 0 && (
          <fieldset>
            <legend className="mb-1 text-caption font-semibold">Own target per {words.kind.toLowerCase()} <span className="font-normal text-muted">(empty uses the one above)</span></legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {meta.classes.map((cls) => (
                <label key={cls.id} className="flex items-center justify-between gap-3 text-small">
                  <span>{cls.name}</span>
                  <input type="number" min={0} step={0.5} aria-label={`${cls.name} target in days`} className={`${inputClass} w-28`} value={rules.byClass[cls.id] ? days(rules.byClass[cls.id]) : ''}
                    onChange={(e) => { const next = { ...rules.byClass }; if (e.target.value) next[cls.id] = hours(e.target.value); else delete next[cls.id]; setRules({ ...rules, byClass: next }); }} />
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <div><Button variant="main" busy={actions.busy === 'save'} onClick={() => void actions.run('save', () => api('/settings/deadlines', { method: 'PUT', body: rules }), 'Saved. Open files have their due dates updated.')}>Save targets</Button></div>
      </div>
    </Sheet>
  );
}

const blankField: CustomField = { key: '', label: '', type: 'text', options: [], required: false, sensitive: '', onDesk: false };
const typeNames: Record<CustomField['type'], string> = { text: 'Text', number: 'Number', date: 'Date', select: 'Choice from a list', yesno: 'Yes or no' };
const sensitiveNames = { '': 'Not sensitive', identity: 'ID numbers', contact: 'Contact details', bank: 'Bank details', money: 'Amounts' };

/** The organisation's own details on every file. */
export function CustomFieldSettings({ meta }: { meta: Meta }) {
  const [fields, setFields] = useState<CustomField[] | null>(null);
  const actions = useActions();
  useEffect(() => { void api<CustomField[]>('/settings/fields').then(setFields); }, []);
  if (!fields) return <Sheet title="Your own fields"><Loading /></Sheet>;
  const change = (index: number, patch: Partial<CustomField>) => setFields(fields.map((field, i) => (i === index ? { ...field, ...patch } : field)));
  const move = (index: number, by: number) => {
    const next = [...fields];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    setFields(next);
  };

  return (
    <Sheet title="Your own fields">
      {actions.messages}
      <p className="mb-3 text-small text-muted">Details your organisation records on every {meta.industry.words.file}, beside the built-in ones: a broker code, a branch, a reserve. Mark a field sensitive and the user types that hide that kind of detail never see it.</p>
      <ul className="mb-3 grid gap-2">
        {fields.map((field, index) => (
          <li key={index} className="grid gap-2 rounded-md border border-line p-3 sm:grid-cols-[1fr_11rem_11rem_auto] sm:items-end">
            <Field label="Name"><input className={inputClass} value={field.label} onChange={(e) => change(index, { label: e.target.value })} /></Field>
            <Field label="Kind">
              <select className={inputClass} value={field.type} onChange={(e) => change(index, { type: e.target.value as CustomField['type'] })}>
                {Object.entries(typeNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </Field>
            <Field label="Sensitive">
              <select className={inputClass} value={field.sensitive} onChange={(e) => change(index, { sensitive: e.target.value as CustomField['sensitive'] })}>
                {Object.entries(sensitiveNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </Field>
            <span className="flex gap-1 pb-1">
              <button type="button" aria-label="Move up" disabled={!index} className="grid size-9 place-items-center rounded-md border border-line disabled:opacity-30" onClick={() => move(index, -1)}><ArrowUp className="size-4" aria-hidden="true" /></button>
              <button type="button" aria-label="Move down" disabled={index === fields.length - 1} className="grid size-9 place-items-center rounded-md border border-line disabled:opacity-30" onClick={() => move(index, 1)}><ArrowDown className="size-4" aria-hidden="true" /></button>
              <button type="button" aria-label={`Remove ${field.label || 'field'}`} className="grid size-9 place-items-center rounded-md border border-line" onClick={() => setFields(fields.filter((_, i) => i !== index))}><X className="size-4" aria-hidden="true" /></button>
            </span>
            {field.type === 'select' && (
              <div className="sm:col-span-4">
                <Field label="Choices, one per line"><textarea className={`${inputClass} min-h-20`} value={field.options.join('\n')} onChange={(e) => change(index, { options: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) })} /></Field>
              </div>
            )}
            <div className="flex flex-wrap gap-4 text-small sm:col-span-4">
              <label className="flex items-center gap-2"><input type="checkbox" checked={field.onDesk} onChange={(e) => change(index, { onDesk: e.target.checked })} /> Show on the desk and in exports</label>
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setFields([...fields, { ...blankField }])}><Plus className="size-4" aria-hidden="true" /> Add a field</Button>
        <Button variant="main" busy={actions.busy === 'save'} onClick={() => void actions.run('save', async () => setFields(await api<CustomField[]>('/settings/fields', { method: 'PUT', body: fields })), 'Fields saved.')}>Save fields</Button>
      </div>
    </Sheet>
  );
}

/** The organisation's name, logo and colour, shown in the app and on its client pages. */
export function BrandingSettings({ reloadMeta }: { reloadMeta: () => void }) {
  const [brand, setBrand] = useState<{ name: string; logo: string; color: string } | null>(null);
  const actions = useActions();
  useEffect(() => { void api<{ name: string; logo: string; color: string }>('/settings/branding').then(setBrand); }, []);
  if (!brand) return <Sheet title="Branding"><Loading /></Sheet>;
  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 200_000) return actions.setProblem('Use a logo under 200 KB.');
    const reader = new FileReader();
    reader.onload = () => setBrand({ ...brand, logo: String(reader.result) });
    reader.readAsDataURL(file);
  };
  return (
    <Sheet title="Branding">
      {actions.messages}
      <p className="mb-3 text-small text-muted">Your name and logo appear at the top of the app for your people. The colour is used on the pages your clients see.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Organisation name"><input className={inputClass} value={brand.name} onChange={(e) => setBrand({ ...brand, name: e.target.value })} /></Field>
        <Field label="Colour for client pages" hint="Leave empty for black.">
          <span className="flex items-center gap-2">
            <input type="color" aria-label="Pick a colour" className="h-11 w-14 rounded-md border border-line" value={brand.color || '#000000'} onChange={(e) => setBrand({ ...brand, color: e.target.value })} />
            <input className={inputClass} placeholder="#1F4E79" value={brand.color} onChange={(e) => setBrand({ ...brand, color: e.target.value })} />
          </span>
        </Field>
        <Field label="Logo" hint="PNG, JPEG or WebP, under 200 KB. A wide logo on a clear background works best.">
          <input type="file" accept="image/png,image/jpeg,image/webp" className="text-small" onChange={pick} />
        </Field>
        {brand.logo && (
          <div className="flex items-center gap-3">
            <img src={brand.logo} alt="Your logo" className="h-12 max-w-[12rem] rounded-md border border-line bg-white object-contain p-1" />
            <Button onClick={() => setBrand({ ...brand, logo: '' })}>Remove</Button>
          </div>
        )}
      </div>
      <Button className="mt-4" variant="main" busy={actions.busy === 'save'} onClick={() => void actions.run('save', async () => { await api('/settings/branding', { method: 'PUT', body: brand }); reloadMeta(); }, 'Branding saved.')}>Save branding</Button>
    </Sheet>
  );
}

/** Whether everyone must use two-step sign-in, and who has not set it up yet. */
export function SecurityPolicy() {
  const [policy, setPolicy] = useState<{ require2fa: boolean; withoutTwoStep: { id: string; name: string; email: string }[]; total: number } | null>(null);
  const actions = useActions();
  const load = () => api<NonNullable<typeof policy>>('/settings/security').then(setPolicy);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, []);
  if (!policy) return <Sheet title="Security for everyone"><Loading /></Sheet>;
  const sso = 'Google and Microsoft sign-in are switched on by the platform administrator. Each person still needs an account added by their manager.';
  return (
    <Sheet title="Security for everyone">
      {actions.messages}
      <label className="flex items-start gap-2 text-small">
        <input type="checkbox" className="mt-1" checked={policy.require2fa}
          onChange={(e) => { const on = e.target.checked; void actions.run('policy', async () => { await api('/settings/security', { method: 'PUT', body: { require2fa: on } }); await load(); }, on ? 'Everyone will be asked to set it up at their next visit.' : 'Two-step sign-in is now optional.'); }} />
        <span className="font-semibold">Require two-step sign-in<span className="block text-caption font-normal text-muted">Everyone signs in with a code from their phone as well as their password. People without it are asked to set it up before they can do anything else.</span></span>
      </label>
      <p className="mt-3 text-small">{policy.total - policy.withoutTwoStep.length} of {policy.total} people use it.{policy.withoutTwoStep.length > 0 && ` Not yet: ${policy.withoutTwoStep.slice(0, 8).map((p) => p.name).join(', ')}${policy.withoutTwoStep.length > 8 ? '…' : ''}.`}</p>
      <p className="mt-2 text-caption text-muted">{sso}</p>
    </Sheet>
  );
}
