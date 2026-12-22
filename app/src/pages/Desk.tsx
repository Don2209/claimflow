import { useEffect, useState } from 'react';
import { Clock, Download, FileSpreadsheet, Flag, Plus, Search } from 'lucide-react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { api, can, type ClaimRow, type CustomField } from '../api';
import type { ShellContext } from '../Shell';
import { Button, inputClass, Loading, Notice, PageTitle, StageStamp, formatDate } from '../ui';

const order = ['needs_person', 'flagged', 'missing', 'ready', 'reading', 'new', 'handed_over'];
const PAGE = 200;

export function Desk() {
  const { user, meta } = useOutletContext<ShellContext>();
  const { words, fields } = meta.industry;
  const navigate = useNavigate();
  const [rows, setRows] = useState<ClaimRow[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('');
  const [who, setWho] = useState<'' | 'me' | 'none'>('');
  // Opened from "See them" on My work, the desk starts on overdue files.
  const [params] = useSearchParams();
  const [due, setDue] = useState<'' | 'overdue' | 'soon'>(params.get('due') === 'overdue' ? 'overdue' : '');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [people, setPeople] = useState<{ id: string; name: string; open: number }[] | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkNote, setBulkNote] = useState('');
  const canBulk = can(user, 'allocation.assign', 'files.handover');
  const [fieldDefs, setFieldDefs] = useState<CustomField[]>([]);
  useEffect(() => { void api<CustomField[]>('/settings/fields').then(setFieldDefs).catch(() => undefined); }, []);
  const [more, setMore] = useState<ClaimRow[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const query = `/claims?limit=${PAGE}&q=${encodeURIComponent(q)}${who ? `&assigned=${who}` : ''}${due ? `&due=${due}` : ''}`;
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setMore([]);
    const load = () =>
      api<ClaimRow[]>(query)
        .then((data) => {
          if (live) {
            setRows(data);
            setError('');
          }
        })
        .catch((err) => live && setError(err.message));
    const timer = setTimeout(load, q ? 200 : 0);
    const refresh = setInterval(load, 8000);
    return () => {
      live = false;
      clearTimeout(timer);
      clearInterval(refresh);
    };
  }, [query, q, tick]);

  const toggle = (id: string) => setPicked((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const bulk = async (body: { action: 'assign' | 'unassign' | 'handover'; userId?: string }, label: string) => {
    setBulkBusy(true);
    setBulkNote('');
    try {
      const res = await api<{ done: number; skipped: number }>('/claims/bulk', { body: { ...body, ids: [...picked] } });
      setBulkNote(`${res.done} ${label}${res.skipped ? `, ${res.skipped} left as they were` : ''}.`);
      setPicked(new Set());
      setTick((n) => n + 1);
    } catch (err) {
      setError((err as Error).message);
    }
    setBulkBusy(false);
  };

  const all = rows ? [...rows, ...more.filter((row) => !rows.some((first) => first.id === row.id))] : null;
  const last = all?.[all.length - 1];
  const hasMore = Boolean(last) && (more.length ? more.length % PAGE === 0 : rows?.length === PAGE);
  const loadMore = () => {
    if (!last) return;
    setLoadingMore(true);
    api<ClaimRow[]>(`${query}&before=${encodeURIComponent(`${last.updatedAt}|${last.id}`)}`)
      .then((page) => setMore((current) => [...current, ...page]))
      .catch((err) => setError(err.message))
      .finally(() => setLoadingMore(false));
  };

  const labels = new Map(fieldDefs.map((field) => [field.key, field.label]));
  const counts = order.map((key) => ({ key, label: meta.stages[key], n: all?.filter((row) => row.stage === key).length ?? 0 })).filter((item) => item.n);
  const shown = (all ?? []).filter((row) => !stage || row.stage === stage);

  return (
    <>
      <PageTitle title={words.desk}>
        {can(user, 'files.export') && <a href="/api/export/claims.csv"><Button tabIndex={-1}><Download className="size-4" aria-hidden="true" /> CSV</Button></a>}
        {can(user, 'files.export') && <a href="/api/export/claims.xlsx"><Button tabIndex={-1}><FileSpreadsheet className="size-4" aria-hidden="true" /> Excel</Button></a>}
        {can(user, 'files.create') && <Link to="/claims/new"><Button variant="main" tabIndex={-1}><Plus className="size-4" aria-hidden="true" /> Open {words.aFile}</Button></Link>}
      </PageTitle>
      {error && <div className="mb-4"><Notice tone="danger">{error}</Notice></div>}

      <div className="mb-4 flex flex-col gap-3 md:flex-row md:items-center">
        <div className="relative md:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input aria-label={`Search ${words.files}`} className={cn(inputClass, 'pl-9')} placeholder="Reference, name or number" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {user.scope !== 'own' && (
          <div className="flex gap-1.5" role="group" aria-label="Filter by who has it">
            <Chip active={!who} onClick={() => setWho('')}>Everyone's</Chip>
            <Chip active={who === 'me'} onClick={() => setWho(who === 'me' ? '' : 'me')}>Mine</Chip>
            <Chip active={who === 'none'} onClick={() => setWho(who === 'none' ? '' : 'none')}>Nobody yet</Chip>
          </div>
        )}
        <div className="flex gap-1.5" role="group" aria-label="Filter by deadline">
          <Chip active={due === 'overdue'} onClick={() => setDue(due === 'overdue' ? '' : 'overdue')}>Overdue</Chip>
          <Chip active={due === 'soon'} onClick={() => setDue(due === 'soon' ? '' : 'soon')}>Due in a day</Chip>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter by stage">
          <Chip active={!stage} onClick={() => setStage('')}>All {all ? `(${all.length}${hasMore ? '+' : ''})` : ''}</Chip>
          {counts.map((item) => (
            <Chip key={item.key} active={stage === item.key} onClick={() => setStage(stage === item.key ? '' : item.key)}>{item.label} ({item.n})</Chip>
          ))}
        </div>
      </div>

      {bulkNote && <div className="mb-3"><Notice tone="ok">{bulkNote}</Notice></div>}
      {picked.size > 0 && (
        <div className="sticky top-14 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-md border border-fg bg-surface px-3 py-2 shadow-sm lg:top-2">
          <strong className="text-small">{picked.size} chosen</strong>
          {can(user, 'allocation.assign') && (people ? (
            <select aria-label="Give the chosen files to" className={cn(inputClass, 'w-auto min-w-48')} value="" disabled={bulkBusy}
              onChange={(e) => { const person = people.find((p) => p.id === e.target.value); if (person) void bulk({ action: 'assign', userId: person.id }, `given to ${person.name}`); }}>
              <option value="">Give them to…</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.open} open)</option>)}
            </select>
          ) : <Button onClick={() => void api<{ people: { id: string; name: string; open: number }[] }>('/allocation').then((b) => setPeople(b.people), (err) => setError(err.message))}>Give them to someone</Button>)}
          {can(user, 'allocation.assign') && <Button busy={bulkBusy} onClick={() => void bulk({ action: 'unassign' }, 'taken back for allocation')}>Take them back</Button>}
          {can(user, 'files.handover') && <Button busy={bulkBusy} onClick={() => { if (window.confirm(`Hand over ${picked.size} ${words.files}?`)) void bulk({ action: 'handover' }, 'handed over'); }}>Hand over</Button>}
          <Button onClick={() => setPicked(new Set())}>Clear</Button>
        </div>
      )}
      {!rows ? <Loading /> : !shown.length ? (
        <div className="rounded-sm bg-paper px-6 py-14 text-center text-paper-ink shadow-outline">
          <p className="pen text-[2.2rem] leading-none">{rows.length || q || who ? 'Nothing matches that.' : 'The desk is clear.'}</p>
          <p className="mt-2 text-small text-muted">{rows.length || q || who ? 'Try a different search or filter.' : can(user, 'files.create') ? `Open your first ${words.file} and add its documents.` : `${words.File}s given to you appear here.`}</p>
        </div>
      ) : (
        <ul className="grid gap-2">
          {shown.map((row) => (
            <li key={row.id} className="flex items-stretch gap-2">
              {canBulk && (
                <label className="flex w-8 shrink-0 cursor-pointer items-center justify-center">
                  <input type="checkbox" aria-label={`Choose ${row.ref}`} checked={picked.has(row.id)} onChange={() => toggle(row.id)} className="size-4" />
                </label>
              )}
              <button type="button" onClick={() => navigate(`/claims/${row.id}`)} className="grid w-full min-w-0 gap-x-4 gap-y-2 rounded-sm bg-paper p-3.5 text-left text-paper-ink shadow-outline transition-transform hover:-translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent md:grid-cols-[9.5rem_minmax(0,1.3fr)_minmax(0,1.5fr)_13.5rem] md:items-center">
                <span>
                  <span className="tabular block text-small font-bold">{row.ref}</span>
                  <span className="block text-caption text-muted">{formatDate(row.createdAt)}</span>
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{row.claimantName || `${fields.person.label} not known yet`}</span>
                  <span className="block truncate text-caption text-muted">{[row.className ?? `${words.kind} not chosen`, row.vehicleReg, row.source].filter(Boolean).join(', ')}</span>
                  {Object.values(row.custom ?? {}).some(Boolean) && (
                    <span className="block truncate text-caption text-muted">{Object.entries(row.custom).filter(([, v]) => v).map(([k, v]) => `${labels.get(k) ?? k}: ${v}`).join(' · ')}</span>
                  )}
                </span>
                <span className="min-w-0 text-caption">
                  {row.missing.length > 0 && <span className="block truncate text-warn">Missing: {row.missing.join(', ')}</span>}
                  <span className="inline-flex items-center gap-3 text-muted">
                    {row.documents} {row.documents === 1 ? 'document' : 'documents'}
                    {row.openFlags > 0 && <span className="inline-flex items-center gap-1 font-semibold text-danger"><Flag className="size-3.5" aria-hidden="true" />{row.openFlags} {row.openFlags === 1 ? 'flag' : 'flags'}</span>}
                  </span>
                </span>
                <span className="md:text-right">
                  <StageStamp stage={row.stage} label={row.stageLabel} />
                  <span className="mt-1 block truncate text-caption text-muted">{row.statusLabel}{row.assignedTo ? ` · ${row.assignedTo.id === user.id ? 'you' : row.assignedTo.name}` : ''}</span>
                  {(row.deadline === 'overdue' || row.deadline === 'soon') && row.dueAt && (
                    <span className={cn('mt-1 inline-flex items-center gap-1 rounded-full border px-2 text-caption', row.deadline === 'overdue' ? 'border-fg bg-fg font-bold text-canvas' : 'border-line-strong')}>
                      <Clock className="size-3" aria-hidden="true" />{row.deadline === 'overdue' ? 'Overdue' : `Due ${formatDate(row.dueAt)}`}
                    </span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {hasMore && !stage && <div className="mt-4 text-center"><Button busy={loadingMore} onClick={loadMore}>Show more</Button></div>}
    </>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} className={cn('min-h-9 rounded-full border px-3 text-caption font-semibold transition-colors', active ? 'border-fg bg-fg text-canvas' : 'border-line-strong bg-surface hover:bg-fg hover:text-canvas')}>
      {children}
    </button>
  );
}
