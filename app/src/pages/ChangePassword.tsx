import { useState, type FormEvent } from 'react';
import { api, type User } from '../api';
import { Button, Field, inputClass, Notice, Sheet } from '../ui';

/** Shown to someone signed in with a temporary password, before anything else. */
export function ChangePassword({ user, onDone }: { user: User; onDone: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      await api('/me/password', { body: { current, next } });
      onDone();
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto grid min-h-dvh max-w-md content-center px-4">
      <Sheet title={`Welcome, ${user.name.split(' ')[0]}`}>
        <p className="mb-4 text-small text-muted">You signed in with a temporary password. Choose your own to carry on.</p>
        <form onSubmit={save} className="grid gap-3">
          {problem && <Notice tone="danger">{problem}</Notice>}
          <Field label="Temporary password"><input required type="password" autoComplete="current-password" className={inputClass} value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
          <Field label="New password" hint="At least 10 characters."><input required minLength={10} type="password" autoComplete="new-password" className={inputClass} value={next} onChange={(e) => setNext(e.target.value)} /></Field>
          <div><Button type="submit" variant="main" busy={busy}>Save and continue</Button></div>
        </form>
      </Sheet>
    </main>
  );
}
