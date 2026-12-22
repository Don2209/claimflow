import { Link, useOutletContext } from 'react-router-dom';
import { api, can, type ClaimRow, type DocRequest } from '../api';
import { daysSince, Empty, Tag } from '../parts';
import type { ShellContext } from '../Shell';
import { formatDate, Loading, Notice, PageTitle, useLoad } from '../ui';

type Row = ClaimRow & { request: DocRequest | null };
const requestState: Record<string, string> = {
  draft: 'Request drafted, waiting for approval', approved: 'Request approved', sent: 'Request sent', fulfilled: 'Everything arrived', cancelled: 'Request withdrawn',
};

/** Files held back until their required documents arrive. Nothing here can be allocated, so no one starts a file that cannot be finished. */
export function Validation() {
  const { user, meta } = useOutletContext<ShellContext>();
  const { words } = meta.industry;
  const { data, error } = useLoad(() => api<Row[]>('/validation'));
  const canRequest = can(user, 'requests.send', 'requests.approve');

  return (
    <>
      <PageTitle title="Validation" />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">
        {words.File}s wait here until every required document has arrived. ClaimsFlow drafts the request for what is missing; once it all comes in, the {words.file} moves on to allocation by itself.
      </p>
      {error ? <Notice tone="danger">{error}</Notice> : !data ? <Loading /> : !data.length ? (
        <Empty title="Nothing waiting.">Every {words.file} has what it needs.</Empty>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line bg-surface">
          <table className="w-full min-w-[760px] text-left text-small">
            <thead className="border-b border-line text-caption text-muted">
              <tr><th className="px-4 py-2.5 font-semibold">{words.File}</th><th className="px-4 py-2.5 font-semibold">Still missing</th><th className="px-4 py-2.5 font-semibold">Request</th><th className="px-4 py-2.5 font-semibold">Waiting</th></tr>
            </thead>
            <tbody>
              {data.map((row) => {
                const days = daysSince(row.createdAt);
                return (
                  <tr key={row.id} className="border-b border-line align-top last:border-0">
                    <td className="px-4 py-3">
                      <Link className="font-semibold underline" to={`/claims/${row.id}`}>{row.ref}</Link>
                      <span className="block text-caption text-muted">{row.claimantName || 'No name yet'}{row.className ? ` · ${row.className}` : ''}</span>
                    </td>
                    <td className="px-4 py-3">
                      {row.status === 'intake' && !row.missing.length ? <span className="text-muted">Still being read, or no {words.kind} chosen yet</span> : (
                        <ul className="flex flex-wrap gap-1">{row.missing.map((item) => <li key={item}><Tag>{item}</Tag></li>)}</ul>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {row.request ? (
                        <>
                          <span className={row.request.status === 'draft' ? 'font-semibold' : ''}>{requestState[row.request.status] ?? row.request.status}</span>
                          {row.request.sentAt && <span className="block text-caption text-muted">Sent {formatDate(row.request.sentAt)}{row.request.remindersSent ? `, ${row.request.remindersSent} reminder${row.request.remindersSent > 1 ? 's' : ''}` : ''}</span>}
                          {row.request.status === 'draft' && canRequest && <Link className="block text-caption underline" to="/requests">Review it</Link>}
                        </>
                      ) : <span className="text-muted">None yet</span>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">{days === 0 ? 'Today' : `${days} day${days > 1 ? 's' : ''}`}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
