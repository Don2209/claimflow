import { setSetting, setting } from './db.ts';

/**
 * An organisation's own details on every file, beyond the industry's built-in ones: a broker code, a branch, a risk
 * score, a loan product. Each can be marked as one of the sensitive kinds, so the user types that hide that kind
 * never receive its value.
 */
export type CustomField = {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'select' | 'yesno';
  options: string[];
  required: boolean;
  /** One of SENSITIVE_FIELDS' ids, or empty. */
  sensitive: '' | 'identity' | 'contact' | 'bank' | 'money';
  /** Shown as a column on the desk. */
  onDesk: boolean;
};

export async function customFields(): Promise<CustomField[]> {
  return JSON.parse(await setting('fields', '[]')) as CustomField[];
}
export const saveCustomFields = (fields: CustomField[]) => setSetting('fields', JSON.stringify(fields));

export const keyFrom = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'field';

/** Checks and tidies values against the definitions. Returns a message for the first problem, or the clean values. */
export function cleanValues(fields: CustomField[], input: Record<string, unknown>, existing: Record<string, unknown>): { values: Record<string, string> } | { problem: string } {
  const values: Record<string, string> = Object.fromEntries(Object.entries(existing).map(([key, value]) => [key, String(value ?? '')]));
  for (const field of fields) {
    if (!(field.key in input)) continue;
    const raw = String(input[field.key] ?? '').trim().slice(0, 500);
    if (!raw) { delete values[field.key]; continue; }
    if (field.type === 'number' && !Number.isFinite(Number(raw.replace(/[, ]/g, '')))) return { problem: `${field.label} must be a number.` };
    if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { problem: `${field.label} must be a full date.` };
    if (field.type === 'select' && !field.options.includes(raw)) return { problem: `Choose ${field.label} from the list.` };
    if (field.type === 'yesno' && !['yes', 'no'].includes(raw)) return { problem: `${field.label} must be yes or no.` };
    values[field.key] = field.type === 'number' ? String(Number(raw.replace(/[, ]/g, ''))) : raw;
  }
  return { values };
}
