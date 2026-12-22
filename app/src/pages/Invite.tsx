import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { LogoMark } from '@/components/Logo';
import { api } from '../api';
import { Button, Field, inputClass, Loading, Notice, Sheet, useLoad } from '../ui';

/** The one-time link a new person opens to choose their password, or someone who forgot theirs opens to choose a new one. */
export function Invite() {
  const { token = '' } = useParams();
  const { data, error } = useLoad(() => api<{ name: string; email: string; organisation: string; kind: 'invite' | 'reset' }>(`/invite/${token}`), [token]);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [ticket, setTicket] = useState('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const reset = data?.kind === 'reset';

  async function accept(event: FormEvent) {
    event.preventDefault();
    setProblem('');
    if (!ticket && password !== again) return setProblem('The two passwords are not the same.');
    setBusy(true);
    try {
      const answer = ticket
        ? await api('/login/code', { body: { ticket, code } })
        : await api<{ needsCode?: boolean; ticket?: string }>(`/invite/${token}`, { body: { password } });
      // Two-step sign-in is on: the password is saved, and the code still has to be given.
      if (!ticket && answer.needsCode) {
        setTicket(answer.ticket!);
        setBusy(false);
        return;
      }
      window.location.assign('/');
    } catch (err) {
      setProblem((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center gap-5 px-4 py-10">
      <span className="inline-flex items-center gap-2 font-display text-[1.6rem] font-extrabold"><LogoMark /> ClaimsFlow</span>
      {error ? <Notice tone="danger">{reset ? 'This link has expired or was already used. Ask for a new one from the sign-in page.' : error}</Notice> : !data ? <Loading /> : (
        <Sheet title={reset ? 'Choose a new password' : `Welcome, ${data.name.split(' ')[0]}`}>
          <p className="mb-4 text-small text-muted">
            {reset
              ? <>For {data.email}. Every device signed in to this account will be signed out.</>
              : <>You have been added to <strong className="text-fg">{data.organisation}</strong> as {data.email}. Choose a password to sign in.</>}
          </p>
          <form onSubmit={accept} className="grid gap-3">
            {problem && <Notice tone="danger">{problem}</Notice>}
            <input type="email" value={data.email} autoComplete="username" readOnly hidden />
            {ticket ? (
              <Field label="Code from your authenticator app" hint="Your new password is saved. Enter a code, or a recovery code, to finish.">
                <input required inputMode="numeric" autoComplete="one-time-code" maxLength={11} className={inputClass} value={code} onChange={(e) => setCode(e.target.value)} />
              </Field>
            ) : (
              <>
                <Field label="Password" hint="At least 10 characters."><input required minLength={10} type="password" autoComplete="new-password" className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
                <Field label="The same password again"><input required minLength={10} type="password" autoComplete="new-password" className={inputClass} value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
              </>
            )}
            <div><Button type="submit" variant="main" busy={busy}>{ticket ? 'Confirm and sign in' : reset ? 'Save and sign in' : 'Set password and sign in'}</Button></div>
          </form>
        </Sheet>
      )}
    </main>
  );
}
