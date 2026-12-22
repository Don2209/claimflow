import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { LogoMark } from '@/components/Logo';
import { api } from './api';
import { useActions } from './parts';
import { Button, Field, formatTime, inputClass, Loading, Notice, Sheet } from './ui';

type Security = {
  twoStep: boolean; recoveryLeft: number; required: boolean; notifyEmail: boolean;
  sessions: { id: string; createdAt: string; lastSeenAt: string; device: string; ip: string; method: string; current: boolean }[];
};

/** A readable name for a browser's user-agent string. */
const deviceName = (agent: string) => {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Chrome\//.test(agent) ? 'Chrome' : /Firefox\//.test(agent) ? 'Firefox' : /Safari\//.test(agent) ? 'Safari' : 'A browser';
  const system = /Windows/.test(agent) ? 'Windows' : /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iPhone or iPad' : /Mac OS/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
};
const methodName: Record<string, string> = { password: 'password', code: 'password and code', google: 'Google', microsoft: 'Microsoft', invite: 'invitation link' };

/** Turning on an authenticator app: scan, confirm a code, keep the recovery codes. */
export function TwoStepSetup({ onDone }: { onDone: () => void }) {
  const [secret, setSecret] = useState<{ secret: string; url: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const actions = useActions();
  useEffect(() => {
    void actions.run('start', async () => {
      const made = await api<{ secret: string; url: string }>('/me/two-step/start', { method: 'POST' });
      setSecret({ ...made, qr: await QRCode.toDataURL(made.url, { margin: 1, width: 200 }) });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const confirm = (event: FormEvent) => {
    event.preventDefault();
    void actions.run('confirm', async () => setCodes((await api<{ recoveryCodes: string[] }>('/me/two-step/confirm', { body: { code } })).recoveryCodes));
  };
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;
  return (
    <div className="grid gap-4">
      {actions.messages}
      {!secret ? <Loading /> : (
        <>
          <ol className="grid list-decimal gap-2 pl-5 text-small">
            <li>Open an authenticator app on your phone: Microsoft Authenticator, Google Authenticator, or any other.</li>
            <li>Scan this code with it. Or type the key below by hand.</li>
            <li>Enter the 6-digit code the app shows.</li>
          </ol>
          <div className="flex flex-wrap items-center gap-4">
            <img src={secret.qr} alt="QR code to scan with an authenticator app" className="size-[200px] rounded-md border border-line bg-white p-1" />
            <code className="max-w-full break-all rounded-md border border-line px-2 py-1 text-caption">{secret.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </div>
          <form onSubmit={confirm} className="flex flex-wrap items-end gap-2">
            <Field label="Code from the app">
              <input required inputMode="numeric" autoComplete="one-time-code" maxLength={7} className={`${inputClass} w-40`} value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
            <Button type="submit" variant="main" busy={actions.busy === 'confirm'}>Turn on</Button>
          </form>
        </>
      )}
    </div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-3">
      <Notice tone="ok">Two-step sign-in is on. Keep these recovery codes somewhere safe: each one signs you in once if you lose your phone. They will not be shown again.</Notice>
      <ul className="grid grid-cols-2 gap-1.5 rounded-md border border-line p-3 font-mono text-small sm:grid-cols-5">{codes.map((code) => <li key={code}>{code}</li>)}</ul>
      <div className="flex gap-2">
        <Button onClick={() => void navigator.clipboard.writeText(codes.join('\n')).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy codes'}</Button>
        <Button variant="main" onClick={onDone}>I have saved them</Button>
      </div>
    </div>
  );
}

/** Shown before anything else when the organisation requires two-step sign-in and this person has not set it up. */
export function TwoStepGate({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-xl content-center gap-5 px-4 py-10">
      <span className="inline-flex items-center gap-2 font-display text-[1.6rem] font-extrabold"><LogoMark /> ClaimsFlow</span>
      <Sheet title="Set up two-step sign-in">
        <p className="mb-4 text-small text-muted">Your organisation asks everyone to sign in with a code from their phone as well as their password. It takes a minute.</p>
        <TwoStepSetup onDone={onDone} />
      </Sheet>
      <button type="button" className="justify-self-start text-small underline" onClick={onSignOut}>Sign out</button>
    </main>
  );
}

/** Settings: this person's own sign-in, devices and email notices. */
export function MySecurity() {
  const [data, setData] = useState<Security | null>(null);
  const [setup, setSetup] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [allSessions, setAllSessions] = useState(false);
  const actions = useActions();
  const load = () => api<Security>('/me/security').then(setData);
  useEffect(() => { void load(); }, []);
  if (!data) return <Sheet title="Sign-in and security"><Loading /></Sheet>;
  const withPassword = (label: string, run: (password: string) => Promise<unknown>) => {
    const password = window.prompt(`${label}\n\nEnter your password to confirm.`);
    if (password) void actions.run(label, () => run(password));
  };

  return (
    <Sheet title="Sign-in and security">
      {actions.messages}
      <div className="grid gap-5">
        <section>
          <h3 className="text-small font-semibold">Two-step sign-in</h3>
          {codes ? <RecoveryCodes codes={codes} onDone={() => setCodes(null)} /> : data.twoStep ? (
            <>
              <p className="mb-2 text-small text-muted">On. You sign in with your password and a code from your phone. {data.recoveryLeft} recovery codes left.</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => withPassword('New recovery codes', async (password) => setCodes((await api<{ recoveryCodes: string[] }>('/me/two-step/recovery', { body: { password } })).recoveryCodes))}>New recovery codes</Button>
                {!data.required && <Button variant="danger" onClick={() => withPassword('Turn off two-step sign-in', async (password) => { await api('/me/two-step/off', { body: { password } }); await load(); })}>Turn off</Button>}
              </div>
            </>
          ) : setup ? (
            <TwoStepSetup onDone={() => { setSetup(false); void load(); }} />
          ) : (
            <>
              <p className="mb-2 text-small text-muted">Off. With it on, someone who learns your password still cannot sign in without your phone.</p>
              <Button variant="main" onClick={() => setSetup(true)}>Turn on</Button>
            </>
          )}
        </section>

        <section>
          <h3 className="mb-1 text-small font-semibold">Where you are signed in</h3>
          <ul className="grid gap-1.5">
            {(allSessions ? data.sessions : data.sessions.slice(0, 5)).map((session) => (
              <li key={session.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-small">
                <span>
                  <strong>{deviceName(session.device)}</strong>{session.current && ' (this one)'}
                  <span className="block text-caption text-muted">{[
                    session.createdAt ? `Signed in with ${methodName[session.method] ?? session.method} ${formatTime(session.createdAt)}` : `Signed in with ${methodName[session.method] ?? session.method}`,
                    session.lastSeenAt ? `last used ${formatTime(session.lastSeenAt)}` : '',
                  ].filter(Boolean).join(', ')}</span>
                </span>
                {!session.current && <Button onClick={() => void actions.run(session.id, async () => { await api(`/me/sessions/${session.id}`, { method: 'DELETE' }); await load(); }, 'Signed out.')}>Sign out</Button>}
              </li>
            ))}
          </ul>
          {data.sessions.length > 5 && !allSessions && (
            <button type="button" className="mt-1.5 text-small font-semibold underline" onClick={() => setAllSessions(true)}>Show all {data.sessions.length}</button>
          )}
          {data.sessions.length > 1 && (
            <Button className="mt-2" onClick={() => void actions.run('others', async () => { await api('/me/sessions/end-others', { method: 'POST' }); await load(); }, 'Signed out everywhere else.')}>Sign out everywhere else</Button>
          )}
        </section>

        <section>
          <label className="flex items-start gap-2 text-small">
            <input type="checkbox" className="mt-1" checked={data.notifyEmail}
              onChange={(e) => { const on = e.target.checked; void actions.run('notify', async () => { await api('/me/preferences', { method: 'PUT', body: { notifyEmail: on } }); await load(); }); }} />
            <span className="font-semibold">Email me my notifications<span className="block text-caption font-normal text-muted">Files given to you, mentions, tasks, deadlines and approvals. They always appear under the bell too.</span></span>
          </label>
        </section>
      </div>
    </Sheet>
  );
}
