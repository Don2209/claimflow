import { useState } from 'react';
import { Download } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { api } from '../api';
import { Tabs } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Overview = {
  range: { from: string; to: string };
  statuses: { status: string; label: string; n: number }[];
  opened: number; closed: number; averageDays: number | null; onTime: number | null; overdue: number;
  people: { id: string; name: string; open: number; overdue: number; closed: number; averageDays: number | null }[];
  types: { name: string; n: number; open: number; averageDays: number | null }[];
  weeks: { week: string; start: string; opened: number; closed: number }[];
  decisions: { status: string; outcome: string; n: number; total: number | null }[];
};

function Stat({ label, value, note }: { label: string; value: string | number; note?: string }) {
  return (
    <div className="rounded-md border border-line bg-surface p-4">
      <p className="text-caption text-muted">{label}</p>
      <p className="tabular mt-1 font-display text-[2.25rem] font-extrabold leading-none">{value}</p>
      {note && <p className="mt-1 text-caption text-muted">{note}</p>}
    </div>
  );
}

/** A plain horizontal bar, in ink, scaled to the largest value in its set. */
const Bar = ({ value, max, label }: { value: number; max: number; label: string }) => (
  <div className="flex items-center gap-2" role="img" aria-label={label}>
    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-fg" style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} /></div>
    <span className="tabular w-10 text-right text-caption">{value}</span>
  </div>
);

/** For managers: how much came in and went out, how fast, who carries what, and where time goes. */
export function Reports() {
  const { meta } = useOutletContext<ShellContext>();
  const { words } = meta.industry;
  const [days, setDays] = useState<'7' | '30' | '90' | '365'>('30');
  const { data, error } = useLoad(() => api<Overview>(`/reports/overview?days=${days}`), [days]);
  const File = words.File;

  return (
    <>
      <PageTitle title="Reports">
        <a href={`/api/reports/overview.xlsx?days=${days}`}><Button tabIndex={-1}><Download className="size-4" aria-hidden="true" /> Excel</Button></a>
      </PageTitle>
      <Tabs label="Period" value={days} onChange={setDays} options={[['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']]} />
      {error ? <Notice tone="danger">{error}</Notice> : !data ? <Loading /> : (
        <div className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <Stat label={`${File}s opened`} value={data.opened} />
            <Stat label={`${File}s handed over`} value={data.closed} />
            <Stat label="Average days to hand over" value={data.averageDays ?? '–'} />
            <Stat label="Handed over on time" value={data.onTime === null ? '–' : `${data.onTime}%`} note={data.onTime === null ? 'Set turnaround targets in Settings to see this.' : undefined} />
            <Stat label="Overdue now" value={data.overdue} />
          </div>

          <div className="grid items-start gap-4 xl:grid-cols-2">
            <Sheet title="Opened and handed over, by week">
              {!data.weeks.length ? <p className="text-small text-muted">Nothing in this period.</p> : (() => {
                const max = Math.max(...data.weeks.flatMap((w) => [w.opened, w.closed]));
                return (
                  <ul className="grid gap-2.5">
                    {data.weeks.map((week) => (
                      <li key={week.week} className="grid grid-cols-[5.5rem_1fr] items-center gap-3 text-caption">
                        <span className="text-muted">{week.start}</span>
                        <span className="grid gap-1">
                          <Bar value={week.opened} max={max} label={`${week.opened} opened`} />
                          <div className="opacity-50"><Bar value={week.closed} max={max} label={`${week.closed} handed over`} /></div>
                        </span>
                      </li>
                    ))}
                  </ul>
                );
              })()}
              <p className="mt-3 flex gap-4 text-caption text-muted"><span><span className="mr-1 inline-block size-2.5 rounded-full bg-fg align-middle" />Opened</span><span><span className="mr-1 inline-block size-2.5 rounded-full bg-fg/50 align-middle" />Handed over</span></p>
            </Sheet>

            <Sheet title="Where every file is now">
              {(() => {
                const max = Math.max(1, ...data.statuses.map((s) => s.n));
                if (!data.statuses.length) return <p className="text-small text-muted">No open files.</p>;
                return (
                  <ul className="grid gap-2">
                    {data.statuses.map((s) => <li key={s.status} className="grid grid-cols-[8rem_1fr] items-center gap-3 text-small"><span>{s.label}</span><Bar value={s.n} max={max} label={`${s.n} ${s.label}`} /></li>)}
                  </ul>
                );
              })()}
            </Sheet>
          </div>

          <Sheet title="People">
            {!data.people.length ? <p className="text-small text-muted">Nobody has been given {words.files} yet.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-left text-small">
                  <thead className="text-caption text-muted"><tr><th className="py-1.5 pr-4 font-semibold">Person</th><th className="pr-4 font-semibold">Open now</th><th className="pr-4 font-semibold">Overdue</th><th className="pr-4 font-semibold">Handed over</th><th className="font-semibold">Average days</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {data.people.map((p) => (
                      <tr key={p.id}><td className="py-2 pr-4 font-semibold">{p.name}</td><td className="tabular pr-4">{p.open}</td><td className={`tabular pr-4 ${p.overdue ? 'font-bold' : ''}`}>{p.overdue}</td><td className="tabular pr-4">{p.closed}</td><td className="tabular">{p.averageDays ?? '–'}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Sheet>

          <div className="grid items-start gap-4 xl:grid-cols-2">
            <Sheet title={`By ${words.kind.toLowerCase()}`}>
              {!data.types.length ? <p className="text-small text-muted">Nothing in this period.</p> : (
                <table className="w-full text-left text-small">
                  <thead className="text-caption text-muted"><tr><th className="py-1.5 pr-4 font-semibold">{words.kind}</th><th className="pr-4 font-semibold">Opened</th><th className="pr-4 font-semibold">Still open</th><th className="font-semibold">Average days</th></tr></thead>
                  <tbody className="divide-y divide-line">{data.types.map((t) => <tr key={t.name}><td className="py-2 pr-4">{t.name}</td><td className="tabular pr-4">{t.n}</td><td className="tabular pr-4">{t.open}</td><td className="tabular">{t.averageDays ?? '–'}</td></tr>)}</tbody>
                </table>
              )}
            </Sheet>
            <Sheet title="Decisions">
              {!data.decisions.length ? <p className="text-small text-muted">No decisions recorded in this period.</p> : (
                <table className="w-full text-left text-small">
                  <thead className="text-caption text-muted"><tr><th className="py-1.5 pr-4 font-semibold">Outcome</th><th className="pr-4 font-semibold">State</th><th className="pr-4 font-semibold">How many</th><th className="font-semibold">{words.value}</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {data.decisions.map((d) => <tr key={`${d.status}${d.outcome}`}><td className="py-2 pr-4 capitalize">{d.outcome}</td><td className="pr-4 capitalize">{d.status}</td><td className="tabular pr-4">{d.n}</td><td className="tabular">{d.total === null ? 'Hidden' : d.total.toLocaleString()}</td></tr>)}
                  </tbody>
                </table>
              )}
            </Sheet>
          </div>
        </div>
      )}
    </>
  );
}
