import { useState } from 'react';
import { Paperclip } from 'lucide-react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { api, type ClaimRow } from '../api';
import { Empty, Tabs, Tag, useActions } from '../parts';
import type { ShellContext } from '../Shell';
import { Button, formatTime, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Item = {
  id: string; channel: string; sender: string; subject: string; snippet: string; classification: string; confidence: string; reasons: string[];
  candidates: { claimId: string; ref: string; name: string; score: number; reasons: string[] }[]; files: { id: string; name: string; size: number }[];
  status: string; claimId: string | null; claimRef: string | null; resolvedBy: string | null; resolvedAt: string | null; createdAt: string;
};
const kinds: Record<string, string> = { new_file: 'New file', correspondence: 'Correspondence', not_relevant: 'Set aside', unsure: 'Waiting' };

/**
 * Email the rules could not sort with confidence. New files and replies that match clearly never come here: they go
 * straight onto the desk or onto their file. A person decides the rest, so nothing is guessed and nothing is allocated twice.
 */
export function Intake() {
  const { meta, reloadMeta } = useOutletContext<ShellContext>();
  const { words } = meta.industry;
  const [tab, setTab] = useState<'waiting' | 'done'>('waiting');
  const { data, error, reload } = useLoad(() => api<Item[]>(`/inbound?status=${tab}`), [tab]);
  const actions = useActions();
  const navigate = useNavigate();
  const resolve = async (item: Item, body: object, message: string) => {
    const ok = await actions.run(item.id, () => api(`/inbound/${item.id}/resolve`, { body }), message);
    if (ok) {
      await reload();
      reloadMeta();
    }
  };

  return (
    <>
      <PageTitle title="Intake" />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">
        Incoming email is sorted before anyone is given work. New {words.files} open by themselves and replies join their {words.file}. Only email that could not be matched with confidence waits here.
      </p>
      {actions.messages}
      <Tabs label="Show" value={tab} onChange={setTab} options={[['waiting', `Waiting to be sorted${meta.counts.waitingToSort ? ` (${meta.counts.waitingToSort})` : ''}`], ['done', 'Recently sorted']]} />
      {error ? <Notice tone="danger">{error}</Notice> : !data ? <Loading /> : !data.length ? (
        <Empty title={tab === 'waiting' ? 'Nothing to sort.' : 'Nothing sorted yet.'}>{tab === 'waiting' ? 'Everything that arrived was matched or opened automatically.' : ''}</Empty>
      ) : (
        <ul className="grid gap-3">
          {data.map((item) => (
            <li key={item.id}>
              <Sheet>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-caption text-muted">{item.sender} · {formatTime(item.createdAt)}</p>
                    <h2 className="mt-0.5 font-semibold">{item.subject || '(no subject)'}</h2>
                    {item.snippet && <p className="mt-1 line-clamp-3 text-small text-muted">{item.snippet}</p>}
                    {item.files.length > 0 && (
                      <p className="mt-2 flex flex-wrap items-center gap-1.5 text-caption"><Paperclip className="size-3.5" aria-hidden="true" />{item.files.map((file) => file.name).join(', ')}</p>
                    )}
                    <ul className="mt-2 grid gap-0.5 text-caption">{item.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                  </div>
                  {tab === 'done' && (
                    <div className="text-right text-caption">
                      <Tag strong={item.classification === 'new_file'}>{kinds[item.classification] ?? item.classification}</Tag>
                      {item.claimRef && <p className="mt-1"><Link className="text-link" to={`/claims/${item.claimId}`}>{item.claimRef}</Link></p>}
                      <p className="mt-1 text-muted">{item.resolvedBy ? `By ${item.resolvedBy}` : 'Automatically'}</p>
                    </div>
                  )}
                </div>
                {tab === 'waiting' && (
                  <div className="mt-4 grid gap-3 border-t border-line pt-3">
                    {item.candidates.length > 0 && (
                      <div>
                        <p className="mb-1.5 text-caption font-semibold">Could belong to</p>
                        <ul className="grid gap-1.5">
                          {item.candidates.map((cand) => (
                            <li key={cand.claimId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2">
                              <span className="min-w-0 text-small">
                                <Link className="font-semibold underline" to={`/claims/${cand.claimId}`}>{cand.ref}</Link> {cand.name && `· ${cand.name}`}
                                <span className="block text-caption text-muted">{cand.reasons.join('; ')}</span>
                              </span>
                              <Button busy={actions.busy === item.id} onClick={() => void resolve(item, { kind: 'attach', claimId: cand.claimId }, `Attached to ${cand.ref}.`)}>Attach here</Button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <OtherFile onPick={(row) => void resolve(item, { kind: 'attach', claimId: row.id }, `Attached to ${row.ref}.`)} />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="main" busy={actions.busy === item.id} onClick={() => void actions.run(item.id, async () => {
                        const res = await api<{ claimId: string }>(`/inbound/${item.id}/resolve`, { body: { kind: 'new' } });
                        reloadMeta();
                        navigate(`/claims/${res.claimId}`);
                      })}>Open a new {words.file}</Button>
                      <Button busy={actions.busy === item.id} onClick={() => void resolve(item, { kind: 'ignore' }, 'Set aside. It will not become work.')}>Not for us</Button>
                    </div>
                  </div>
                )}
              </Sheet>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function OtherFile({ onPick }: { onPick: (row: ClaimRow) => void }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<ClaimRow[]>([]);
  const search = (value: string) => {
    setQ(value);
    if (value.trim().length < 2) return setRows([]);
    void api<ClaimRow[]>(`/claims?status=open&limit=6&q=${encodeURIComponent(value)}`).then(setRows).catch(() => setRows([]));
  };
  return (
    <div>
      <input aria-label="Find another file" className={inputClass} placeholder="Or find another file by reference, name or number" value={q} onChange={(e) => search(e.target.value)} />
      {rows.length > 0 && (
        <ul className="mt-1 grid gap-1">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2 rounded-md border border-line px-3 py-1.5 text-small">
              <span><strong>{row.ref}</strong> {row.claimantName && `· ${row.claimantName}`}</span>
              <Button onClick={() => onPick(row)}>Attach here</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
