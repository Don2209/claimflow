import { useState } from 'react';
import { api } from '../api';
import { Tabs } from '../parts';
import { Button, formatTime, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Row = { id: number; at: string; actor: string; action: string; claim_ref: string | null; detail: string; entity: string | null };
const PAGE = 200;
const kinds: [string, string][] = [['', 'Everything'], ['file', 'Files'], ['person', 'People and sign-ins'], ['role', 'User types'], ['team', 'Teams'], ['request', 'Requests'], ['settings', 'Settings'], ['organisation', 'Organisations']];

export function Audit() {
  const [entity, setEntity] = useState('');
  const { data, error } = useLoad(() => api<Row[]>(`/audit?limit=${PAGE}${entity ? `&entity=${entity}` : ''}`), [entity]);
  const [older, setOlder] = useState<{ for: string; rows: Row[]; done: boolean }>({ for: '', rows: [], done: false });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const extra = older.for === entity ? older.rows : [];
  const rows = [...data, ...extra];
  const more = rows.length > 0 && (older.for === entity ? !older.done : data.length === PAGE);
  const loadOlder = () => {
    setBusy(true);
    api<Row[]>(`/audit?limit=${PAGE}&before=${rows[rows.length - 1].id}${entity ? `&entity=${entity}` : ''}`)
      .then((page) => setOlder({ for: entity, rows: [...extra, ...page], done: page.length < PAGE }), (err) => setProblem(err.message))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <PageTitle title="Audit trail" />
      <Tabs label="Show" value={entity} onChange={setEntity} options={kinds} />
      <Sheet>
        <p className="mb-3 text-caption text-muted">Every action, newest first. Entries cannot be edited or removed, including by Owners.</p>
        {problem && <div className="mb-3"><Notice tone="danger">{problem}</Notice></div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[42rem] text-left text-small">
            <thead className="text-caption text-muted"><tr><th className="py-1.5 pr-4 font-semibold">When</th><th className="pr-4 font-semibold">Who</th><th className="pr-4 font-semibold">What</th><th className="pr-4 font-semibold">File</th><th className="font-semibold">Detail</th></tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.id} className="align-top">
                  <td className="tabular whitespace-nowrap py-1.5 pr-4">{formatTime(row.at)}</td>
                  <td className="pr-4 py-1.5">{row.actor}</td>
                  <td className="pr-4 py-1.5">{row.action}</td>
                  <td className="tabular whitespace-nowrap pr-4 py-1.5">{row.claim_ref}</td>
                  <td className="py-1.5 text-muted">{row.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className="py-6 text-center text-small text-muted">Nothing recorded yet.</p>}
        </div>
        {more && <div className="mt-4 text-center"><Button busy={busy} onClick={loadOlder}>Show older</Button></div>}
      </Sheet>
    </>
  );
}
