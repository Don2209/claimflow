import { useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button, Notice } from './ui';

/** Runs an action and remembers what came of it, for the message strip at the top of a page. */
export function useActions() {
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState('');
  const run = async (key: string, action: () => Promise<unknown>, message = '') => {
    setProblem('');
    setDone('');
    setBusy(key);
    try {
      await action();
      if (message) setDone(message);
      return true;
    } catch (err) {
      setProblem((err as Error).message);
      return false;
    } finally {
      setBusy('');
    }
  };
  const messages = (problem || done) ? (
    <div className="mb-4 grid gap-2">
      {problem && <Notice tone="danger">{problem}</Notice>}
      {done && <Notice tone="ok">{done}</Notice>}
    </div>
  ) : null;
  return { run, busy, messages, setDone, setProblem };
}

export function CopyLink({ link, label = 'Copy link' }: { link: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <code className="min-w-0 max-w-full truncate rounded-md border border-line px-2 py-1 text-caption">{link}</code>
      <Button onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true))}>
        {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />} {copied ? 'Copied' : label}
      </Button>
    </span>
  );
}

export function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (value: T) => void; options: [T, ReactNode][]; label: string }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" role="tab" aria-selected={value === key} onClick={() => onChange(key)}
          className={cn('min-h-9 rounded-full border px-3.5 text-caption font-semibold transition-colors', value === key ? 'border-fg bg-fg text-canvas' : 'border-line-strong bg-surface hover:bg-fg hover:text-canvas')}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-sm bg-paper px-6 py-14 text-center text-paper-ink shadow-outline">
      <p className="pen text-[2.2rem] leading-none">{title}</p>
      {children && <p className="mt-2 text-small text-muted">{children}</p>}
    </div>
  );
}

export function Tag({ children, strong }: { children: ReactNode; strong?: boolean }) {
  return <span className={cn('inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-caption font-semibold', strong ? 'border-fg bg-fg text-canvas' : 'border-line-strong')}>{children}</span>;
}

export const daysSince = (iso: string | null | undefined) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 864e5)) : 0);
