import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AlertTriangle, LoaderCircle, Upload } from 'lucide-react';
import { cn } from '@/lib/cn';

export function Button({ variant = 'quiet', busy, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'main' | 'quiet' | 'danger'; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || busy}
      className={cn(
        'inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-4 py-2 text-small font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border disabled:border-dashed disabled:border-fg disabled:bg-canvas disabled:text-fg',
        variant === 'main' && 'bg-primary text-on-primary border border-primary hover:bg-on-primary hover:text-primary',
        variant === 'quiet' && 'border border-fg/25 bg-transparent text-fg hover:border-fg hover:bg-fg hover:text-canvas',
        variant === 'danger' && 'border border-danger bg-surface text-danger hover:bg-fg hover:text-canvas',
        className,
      )}
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export const inputClass =
  'block min-h-10 w-full rounded-md border border-line bg-surface transition-colors hover:border-fg/40 px-3 py-2 text-small text-fg placeholder:text-muted focus:outline focus:outline-2 focus:outline-offset-1 focus:outline-accent';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-caption font-semibold text-fg">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-caption text-muted">{hint}</span>}
    </label>
  );
}

export function Notice({ tone = 'warn', children }: { tone?: 'warn' | 'danger' | 'ok'; children: ReactNode }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2 rounded-md px-3 py-2.5 text-small',
        tone === 'warn' && 'bg-warn-soft text-warn',
        tone === 'danger' && 'bg-danger-soft text-danger',
        tone === 'ok' && 'bg-ok-soft text-ok',
      )}
    >
      {tone !== 'ok' && <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const stageStyles: Record<string, string> = {
  new: 'border-line-strong text-muted',
  reading: 'border-dotted border-fg text-fg',
  needs_person: 'border-fg bg-fg text-canvas',
  missing: 'border-dashed border-fg text-fg',
  flagged: 'border-fg bg-fg text-canvas',
  ready: 'border-fg text-fg',
  handed_over: 'border-line-strong text-muted',
};

/** The rubber stamp on the front of a file. It is the one thing a handler reads from across the room. */
export function StageStamp({ stage, label, large }: { stage: string; label: string; large?: boolean }) {
  return (
    <span className={cn('inline-block whitespace-nowrap rounded-full border px-3 py-0.5 font-bold uppercase leading-tight tracking-[0.06em]', large ? 'px-4 py-1 text-[0.9rem]' : 'text-[0.72rem]', stageStyles[stage])}>
      {label}
    </span>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <h1 className="font-display text-display-md font-bold tracking-tight">{title}</h1>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

export function Sheet({ title, aside, children, className }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-sm bg-paper p-4 text-paper-ink shadow-outline sm:p-5', className)}>
      {title && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-[1.2rem] font-bold leading-tight tracking-tight">{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

export function Loading() {
  return (
    <div className="flex items-center gap-2 py-16 text-muted" role="status">
      <LoaderCircle className="size-5 animate-spin" aria-hidden="true" /> Loading
    </div>
  );
}

export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(load);
  latest.current = load;
  const reload = useCallback(async () => {
    try {
      setData(await latest.current());
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void reload(), deps);
  return { data, setData, error, reload };
}

export function DropZone({ onFiles, busy, disabled, progress, label, capture }: { onFiles: (files: File[]) => void; busy?: boolean; disabled?: boolean; progress?: number; label: string; capture?: boolean }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (!busy && !disabled) onFiles([...event.dataTransfer.files]);
      }}
      className={cn('rounded-md border-2 border-dashed p-5 text-center transition-colors', over ? 'border-solid border-accent' : 'border-line-strong')}
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".pdf,image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif,.doc,.docx,.xlsx,.txt,.csv"
        aria-label={label}
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      {busy ? (
        <div role="status">
          <p className="text-small font-semibold">Uploading{progress !== undefined ? ` ${Math.round(progress * 100)}%` : ''}</p>
          <div className="mx-auto mt-2 h-1.5 max-w-60 overflow-hidden rounded-full border border-fg">
            <div className="h-full bg-accent transition-all" style={{ width: `${Math.round((progress ?? 0) * 100)}%` }} />
          </div>
        </div>
      ) : (
        <>
          <Button variant="main" disabled={disabled} onClick={() => input.current?.click()}>
            <Upload className="size-4" aria-hidden="true" /> {label}
          </Button>
          <p className="mt-2 text-caption text-muted">
            {capture ? 'Take photos or choose files. ' : 'Or drop files here. '}Photos, PDF, Word, Excel or text files, up to 25 MB each.
          </p>
        </>
      )}
    </div>
  );
}

export const formatDate = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
export const formatTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
