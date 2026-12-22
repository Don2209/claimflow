import { useState, type FormEvent } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';
import { api } from './api';
import { money } from './Commercial';
import { Button, Field, formatDate, inputClass, Notice } from './ui';

export type PortalOfferView = {
  name: string; total: string; currency: string;
  client: { title: string; intro: string; accept: string; counter: string; decline: string };
  current: {
    id: string; round: number; status: string; lines: { label: string; amount: number; kind: 'charge' | 'deduction' | 'info' }[]; total: number;
    figures: { label: string; value: string }[]; schedule: { label: string; amount: number }[]; included: string[]; excluded: string[]; assumptions: string[];
    message: string; phases: string[]; validUntil: string | null; sentAt: string | null; response: string | null; clientAmount: number | null; clientNote: string; respondedAt: string | null;
  };
  earlier: { round: number; total: number; response: string | null; clientAmount: number | null; sentAt: string }[];
};

/** The offer on the client's private page: what is offered and why, and one place to accept, counter or decline. */
export function PortalOffer({ token, offer, onAnswered }: { token: string; offer: PortalOfferView; onAnswered: (view: unknown) => void }) {
  const o = offer.current;
  const cur = offer.currency;
  const [mode, setMode] = useState<'' | 'accepted' | 'countered' | 'declined'>('');
  const [form, setForm] = useState({ name: '', amount: '', note: '' });
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const live = o.status === 'sent';
  const expired = live && o.validUntil !== null && o.validUntil < new Date().toISOString();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      onAnswered(await api(`/portal/${token}/offer`, { body: { response: mode, name: form.name, note: form.note, amount: mode === 'countered' ? Number(form.amount.replace(/[, ]/g, '')) : undefined } }));
      setMode('');
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(false);
  };

  return (
    <section className="mb-6 overflow-hidden rounded-sm border border-line" aria-labelledby="offer-title">
      <div className="bg-fg px-5 py-4 text-canvas">
        <p className="text-caption uppercase tracking-[0.08em] opacity-75">{offer.name}{o.round > 1 ? `, revised (${o.round})` : ''}</p>
        <h2 id="offer-title" className="mt-1 text-[1.35rem] font-bold">{offer.client.title}</h2>
        <p className="mt-2 text-[2.2rem] font-bold leading-none tabular-nums">{money(o.total, cur)}</p>
        <p className="mt-1 text-caption opacity-75">{offer.total}{o.validUntil && live ? `, valid until ${formatDate(o.validUntil)}` : ''}</p>
      </div>
      <div className="grid gap-4 p-5">
        <p className="text-small">{o.message || offer.client.intro}</p>
        <ul className="divide-y divide-line/70 rounded-md border border-line text-small">
          {o.lines.map((line, i) => (
            <li key={i} className={cn('flex justify-between gap-3 px-3 py-2', line.kind === 'info' && 'text-muted')}>
              <span>{line.label}</span><span className="tabular-nums">{line.kind === 'deduction' ? '− ' : ''}{money(line.amount, cur)}</span>
            </li>
          ))}
        </ul>
        {o.figures.length > 0 && (
          <dl className="grid grid-cols-2 gap-2">
            {o.figures.map((f) => <div key={f.label} className="rounded-md border border-line px-3 py-2"><dt className="text-caption text-muted">{f.label}</dt><dd className="font-bold tabular-nums">{f.value}</dd></div>)}
          </dl>
        )}
        {o.schedule.length > 0 && (
          <details className="text-small"><summary className="cursor-pointer font-semibold">Every year, worked out</summary>
            <ul className="mt-2 grid gap-1">{o.schedule.map((row) => <li key={row.label} className="flex justify-between"><span>{row.label}</span><span className="tabular-nums">{money(row.amount, cur)}</span></li>)}</ul>
          </details>
        )}
        {[['Included', o.included], ['Not included', o.excluded], ['We have assumed', o.assumptions]].map(([title, list]) => (list as string[]).length > 0 && (
          <div key={title as string}>
            <h3 className="mb-1 text-small font-semibold">{title as string}</h3>
            <ul className="grid gap-1 text-small">{(list as string[]).map((item) => <li key={item} className="flex gap-2"><Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{item}</li>)}</ul>
          </div>
        ))}

        {o.status === 'accepted' && <Notice tone="ok">You accepted this on {formatDate(o.respondedAt)}. Thank you. The team will be in touch.</Notice>}
        {o.status === 'declined' && <p className="text-small font-semibold">You declined this on {formatDate(o.respondedAt)}.</p>}
        {o.status === 'countered' && <p className="text-small font-semibold">You proposed {money(o.clientAmount, cur)} on {formatDate(o.respondedAt)}. The team will answer here.</p>}
        {expired && <p className="text-small font-semibold">This offer has expired. Ask the team for a new one.</p>}

        {live && !expired && (
          mode ? (
            <form className="grid gap-3 rounded-md border border-fg p-4" onSubmit={(e) => void submit(e)}>
              {mode === 'countered' && <Field label="The amount you propose"><input className={inputClass} inputMode="decimal" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>}
              <Field label={mode === 'countered' ? 'Why (it helps us answer)' : 'Anything to add'}><textarea className={cn(inputClass, 'min-h-16')} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
              <Field label="Your full name" hint="As a record of who answered."><input className={inputClass} required autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              {problem && <Notice tone="danger">{problem}</Notice>}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="main" busy={busy}>{mode === 'accepted' ? offer.client.accept : mode === 'countered' ? 'Send my proposal' : 'Decline'}</Button>
                <Button onClick={() => setMode('')}>Back</Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="main" onClick={() => setMode('accepted')}>{offer.client.accept}</Button>
              <Button onClick={() => setMode('countered')}>{offer.client.counter}</Button>
              <Button onClick={() => setMode('declined')}>{offer.client.decline}</Button>
            </div>
          )
        )}
        {offer.earlier.length > 0 && (
          <details className="text-caption text-muted"><summary className="cursor-pointer">Earlier rounds</summary>
            <ul className="mt-1 grid gap-0.5">{offer.earlier.map((e) => <li key={e.round}>Round {e.round}: {money(e.total, cur)}{e.response === 'countered' ? `, you proposed ${money(e.clientAmount, cur)}` : e.response ? `, ${e.response}` : ''}</li>)}</ul>
          </details>
        )}
      </div>
    </section>
  );
}
