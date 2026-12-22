import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { CopyLink, Tag, useActions } from '../parts';
import { Button, Field, formatTime, inputClass, Loading, Notice, PageTitle, Sheet, useLoad } from '../ui';

type Key = { id: string; name: string; prefix: string; scopes: string[]; createdBy: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null };
type Hook = { id: string; url: string; events: string[]; active: boolean; createdBy: string; createdAt: string; lastStatus: string; lastAt: string | null };
type Delivery = { id: string; event: string; status: string; attempts: number; response: string; at: string };

/** Connecting other systems, such as a core insurance system: API keys to read and write files, and webhooks that announce changes. */
export function Integrations() {
  const { data, error, reload } = useLoad(async () => {
    const [keys, hooks] = await Promise.all([api<Key[]>('/integrations/keys'), api<{ events: Record<string, string>; hooks: Hook[] }>('/integrations/webhooks')]);
    return { keys, ...hooks };
  });
  const actions = useActions();
  const [keyForm, setKeyForm] = useState({ name: '', write: false });
  const [newKey, setNewKey] = useState('');
  const [hookForm, setHookForm] = useState({ url: '', events: [] as string[] });
  const [newSecret, setNewSecret] = useState('');
  const [log, setLog] = useState<{ id: string; rows: Delivery[] } | null>(null);
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Loading />;
  const api_base = `${window.location.origin}/api/v1`;

  const makeKey = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('key', async () => {
      setNewKey((await api<{ key: string }>('/integrations/keys', { body: { name: keyForm.name, scopes: keyForm.write ? ['read', 'write'] : ['read'] } })).key);
      setKeyForm({ name: '', write: false });
      await reload();
    });
  };
  const makeHook = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('hook', async () => {
      setNewSecret((await api<{ secret: string }>('/integrations/webhooks', { body: { ...hookForm, active: true } })).secret);
      setHookForm({ url: '', events: [] });
      await reload();
    });
  };

  return (
    <>
      <PageTitle title="Integrations" />
      <p className="-mt-3 mb-4 max-w-3xl text-small text-muted">Connect ClaimsFlow to your other systems without changing them. They can read files through the API, and be told the moment something happens through webhooks.</p>
      {actions.messages}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Sheet title="API keys">
          {newKey && (
            <div className="mb-4"><Notice tone="ok"><span className="mb-2 block font-semibold">Copy this key now. It will not be shown again.</span><CopyLink link={newKey} label="Copy key" /></Notice></div>
          )}
          <ul className="mb-4 grid gap-1.5">
            {!data.keys.length && <li className="text-small text-muted">No keys yet.</li>}
            {data.keys.map((key) => (
              <li key={key.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-small ${key.revokedAt ? 'opacity-50' : ''}`}>
                <span>
                  <strong>{key.name}</strong> <code className="text-caption">{key.prefix}…</code> {key.scopes.map((s) => <Tag key={s}>{s}</Tag>)}
                  <span className="block text-caption text-muted">
                    {key.revokedAt ? `Revoked ${formatTime(key.revokedAt)}` : key.lastUsedAt ? `Last used ${formatTime(key.lastUsedAt)}` : 'Never used'} · made by {key.createdBy}
                  </span>
                </span>
                {!key.revokedAt && <Button variant="danger" busy={actions.busy === key.id} onClick={() => { if (window.confirm(`Revoke ${key.name}? Anything using it stops working at once.`)) void actions.run(key.id, async () => { await api(`/integrations/keys/${key.id}`, { method: 'DELETE' }); await reload(); }, 'Key revoked.'); }}>Revoke</Button>}
              </li>
            ))}
          </ul>
          <form onSubmit={makeKey} className="grid gap-3 border-t border-line pt-3">
            <Field label="What will use it" hint="For example ICE, the data warehouse or the broker portal."><input required minLength={2} className={inputClass} value={keyForm.name} onChange={(e) => setKeyForm({ ...keyForm, name: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-small"><input type="checkbox" checked={keyForm.write} onChange={(e) => setKeyForm({ ...keyForm, write: e.target.checked })} /> It may also open files and add notes</label>
            <div><Button type="submit" variant="main" busy={actions.busy === 'key'}>Create key</Button></div>
          </form>
          <details className="mt-4 text-small">
            <summary className="cursor-pointer font-semibold">How to use the API</summary>
            <div className="mt-2 grid gap-2 text-caption">
              <p>Send the key in a header on every request: <code>Authorization: Bearer cf_…</code></p>
              <pre className="overflow-x-auto rounded-md border border-line bg-canvas p-2">{`GET  ${api_base}/files?updated_since=2026-12-01T00:00:00Z
GET  ${api_base}/files/CF-2026-00042
POST ${api_base}/files          {"person":"…","reference":"POL-1"}
POST ${api_base}/files/CF-2026-00042/notes   {"body":"…"}`}</pre>
              <p>Lists return <code>{'{ data, next }'}</code>: pass <code>next</code> back as <code>cursor</code> for the next page. Up to 120 requests a minute per key.</p>
            </div>
          </details>
        </Sheet>

        <Sheet title="Webhooks">
          {newSecret && (
            <div className="mb-4"><Notice tone="ok"><span className="mb-2 block font-semibold">The signing secret. Give it to the receiving system now; it will not be shown again.</span><CopyLink link={newSecret} label="Copy secret" /></Notice></div>
          )}
          <ul className="mb-4 grid gap-1.5">
            {!data.hooks.length && <li className="text-small text-muted">No webhooks yet.</li>}
            {data.hooks.map((hook) => (
              <li key={hook.id} className="rounded-md border border-line px-3 py-2 text-small">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-all font-semibold">{hook.url}</span>
                  <span className="flex gap-1.5">
                    <Button onClick={() => void actions.run(`log${hook.id}`, async () => setLog({ id: hook.id, rows: await api<Delivery[]>(`/integrations/webhooks/${hook.id}/deliveries`) }))}>Deliveries</Button>
                    <Button variant="danger" onClick={() => { if (window.confirm('Remove this webhook?')) void actions.run(hook.id, async () => { await api(`/integrations/webhooks/${hook.id}`, { method: 'DELETE' }); await reload(); }); }}>Remove</Button>
                  </span>
                </div>
                <p className="mt-1 text-caption text-muted">
                  {hook.events.length ? hook.events.join(', ') : 'Every event'}
                  {hook.lastAt && ` · last ${hook.lastStatus === 'ok' ? 'delivered' : `failed (${hook.lastStatus})`} ${formatTime(hook.lastAt)}`}
                </p>
                {log?.id === hook.id && (
                  <ul className="mt-2 grid gap-1 border-t border-line pt-2 text-caption">
                    {!log.rows.length && <li className="text-muted">Nothing sent yet.</li>}
                    {log.rows.map((row) => <li key={row.id}><Tag strong={row.status === 'failed'}>{row.status}</Tag> {row.event} · {formatTime(row.at)} · {row.attempts} {row.attempts === 1 ? 'try' : 'tries'}{row.response && ` · ${row.response}`}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {data.hooks.length > 0 && <Button className="mb-4" busy={actions.busy === 'test'} onClick={() => void actions.run('test', () => api('/integrations/webhooks/test', { method: 'POST' }), 'A test event was sent to every webhook that takes new files.')}>Send a test event</Button>}
          <form onSubmit={makeHook} className="grid gap-3 border-t border-line pt-3">
            <Field label="Address" hint="Must be a public https:// address."><input required type="url" className={inputClass} placeholder="https://" value={hookForm.url} onChange={(e) => setHookForm({ ...hookForm, url: e.target.value })} /></Field>
            <fieldset>
              <legend className="mb-1 text-caption font-semibold">Events <span className="font-normal text-muted">(none ticked means all)</span></legend>
              <div className="grid gap-1">
                {Object.entries(data.events).map(([id, label]) => (
                  <label key={id} className="flex items-start gap-2 text-small">
                    <input type="checkbox" className="mt-1" checked={hookForm.events.includes(id)} onChange={(e) => setHookForm({ ...hookForm, events: e.target.checked ? [...hookForm.events, id] : hookForm.events.filter((x) => x !== id) })} />
                    {id} <span className="text-caption text-muted">{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div><Button type="submit" variant="main" busy={actions.busy === 'hook'}>Add webhook</Button></div>
          </form>
          <details className="mt-4 text-small">
            <summary className="cursor-pointer font-semibold">Checking that a webhook came from ClaimsFlow</summary>
            <p className="mt-2 text-caption">Each POST has <code>X-ClaimsFlow-Signature: t=…,v1=…</code>. Work out HMAC-SHA256 of <code>t + "." + body</code> with the secret; it must equal <code>v1</code>, and <code>t</code> should be within five minutes. Failed deliveries are retried for about 15 hours.</p>
          </details>
        </Sheet>
      </div>
    </>
  );
}
