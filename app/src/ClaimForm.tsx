import { type ReactNode } from 'react';
import type { IndustryView, Meta } from './api';
import { Field, inputClass } from './ui';

export type ClaimValues = Record<'class_id' | 'claimant_name' | 'contact_email' | 'contact_phone' | 'policy_number' | 'vehicle_reg' | 'policy_start' | 'policy_end' | 'loss_date' | 'source', string>;

export function ClaimFields({ values, set, meta, industry = meta.industry, children }: { industry?: IndustryView; values: ClaimValues; set: (key: keyof ClaimValues, value: string) => void; meta: Meta; children?: ReactNode }) {
  const text = (key: keyof ClaimValues, label: string, hint?: string, type = 'text') => (
    <Field label={label} hint={hint}>
      <input className={inputClass} type={type} value={values[key]} onChange={(e) => set(key, e.target.value)} />
    </Field>
  );
  const { words, fields } = industry;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={words.kind} hint="This sets the checklist.">
        <select className={inputClass} value={values.class_id} onChange={(e) => set('class_id', e.target.value)}>
          <option value="">Choose later</option>
          {meta.classes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
      {text('claimant_name', fields.person.label)}
      {fields.reference && text('policy_number', fields.reference.label)}
      {fields.subject && text('vehicle_reg', fields.subject.label)}
      {fields.event && text('loss_date', fields.event.label, undefined, 'date')}
      {text('source', words.source, 'Used to show who sends incomplete files.')}
      {fields.start && text('policy_start', fields.start.label, undefined, 'date')}
      {fields.end && text('policy_end', fields.end.label, undefined, 'date')}
      {text('contact_email', 'Email for requests', 'Where the missing-documents request goes.', 'email')}
      {text('contact_phone', 'Phone')}
      {children}
    </div>
  );
}

export const emptyClaim: ClaimValues = { class_id: '', claimant_name: '', contact_email: '', contact_phone: '', policy_number: '', vehicle_reg: '', policy_start: '', policy_end: '', loss_date: '', source: '' };
