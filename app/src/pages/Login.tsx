import { ArrowLeft, ArrowRight, Eye, EyeOff, LoaderCircle } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { LogoMark } from '@/components/Logo';
import photo from '../../../public/photos/jacaranda-tower-1600.webp';
import { api, type User } from '../api';
import { LiquidSplash, type SplashPhase } from '@/components/LiquidSplash';
import { siteUrl, supportEmail } from '../links';

/**
 * The sign-in page. Unlike the rest of the app it uses the website's two colours (ivory on
 * charcoal), its typeface and a colour photograph, because it is the door from the website.
 */
const field =
  'peer block w-full rounded-2xl border border-[#fbfaf6]/10 bg-[#fbfaf6]/[0.04] px-4 pb-2 pt-6 text-[0.9375rem] text-[#fbfaf6] placeholder:text-[#fbfaf6]/45 transition-colors hover:border-[#fbfaf6]/20 focus:border-[#fbfaf6]/50 focus:bg-[#fbfaf6]/[0.07] focus:outline-none focus:ring-4 focus:ring-[#fbfaf6]/[0.06]';

/** The field's name sits inside it, and moves up out of the way once something is typed. */
const floating =
  'pointer-events-none absolute left-4 top-2.5 text-[0.75rem] text-[#fbfaf6]/50 transition-all duration-150 peer-placeholder-shown:top-1/2 peer-placeholder-shown:-translate-y-1/2 peer-placeholder-shown:text-[0.9375rem] peer-focus:top-2.5 peer-focus:translate-y-0 peer-focus:text-[0.75rem]';

export function Login({ onSignedIn }: { onSignedIn: (user: User) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const emailInput = useRef<HTMLInputElement>(null);
  // After the password: the code from an authenticator app. Or the forgotten-password form.
  const [mode, setMode] = useState<'password' | 'code' | 'forgot'>('password');
  const [ticket, setTicket] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState('');
  const [sso, setSso] = useState<{ id: string; label: string }[]>([]);
  const codeInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (mode === 'code') codeInput.current?.focus();
  }, [mode]);
  useEffect(() => {
    void api<{ id: string; label: string }[]>('/sso/providers').then(setSso).catch(() => undefined);
    // A Google or Microsoft sign-in that did not work comes back here with the reason.
    const problem = new URLSearchParams(window.location.search).get('sso_error');
    if (problem) {
      setError(problem);
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  // Start in the email box on a computer. On a phone that would throw the keyboard up at once.
  useEffect(() => {
    if (window.matchMedia('(min-width: 1024px)').matches) emailInput.current?.focus();
  }, []);

  const noteCapsLock = (event: KeyboardEvent<HTMLInputElement>) =>
    setCapsLock(event.getModifierState('CapsLock'));

  const submitButton = useRef<HTMLButtonElement>(null);
  const [splash, setSplash] = useState<{ x: number; y: number; phase: SplashPhase } | null>(null);
  // Settled when the liquid has covered the screen, or drained away again.
  const splashSettled = useRef<() => void>(() => {});
  const splashShown = useRef(false);

  /** Floods the screen from the button. Resolves once it is covered; at once if motion is reduced. */
  function flood(): Promise<void> {
    const button = submitButton.current;
    if (!button || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return Promise.resolve();
    }
    const box = button.getBoundingClientRect();
    splashShown.current = true;
    return new Promise((resolve) => {
      splashSettled.current = resolve;
      setSplash({ x: box.left + box.width / 2, y: box.top + box.height / 2, phase: 'flood' });
    });
  }

  function drain(): Promise<void> {
    if (!splashShown.current) return Promise.resolve();
    return new Promise((resolve) => {
      splashSettled.current = () => {
        splashShown.current = false;
        setSplash(null);
        resolve();
      };
      setSplash((current) => (current ? { ...current, phase: 'drain' } : current));
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    if (mode === 'forgot') {
      try {
        setSent((await api<{ message: string }>('/password/forgot', { body: { email } })).message);
      } catch (err) {
        setError((err as Error).message);
      }
      setBusy(false);
      return;
    }
    const covered = flood();
    try {
      const answer = mode === 'code'
        ? await api<User>('/login/code', { body: { ticket, code } })
        : await api<User | { needsCode: true; ticket: string }>('/login', { body: { email, password } });
      if ('needsCode' in answer) {
        await drain();
        setTicket(answer.ticket);
        setMode('code');
        setBusy(false);
        return;
      }
      // Let the liquid finish covering the screen; the desk then appears beneath it.
      await covered;
      onSignedIn(answer);
    } catch (err) {
      // Pull the liquid back from wherever it has reached, rather than finishing the flood first.
      setError((err as Error).message);
      await drain();
      setBusy(false);
      if (mode === 'code' && /expired/.test((err as Error).message)) { setMode('password'); setCode(''); }
    }
  }

  return (
    <main
      className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-[#0f0f0e] p-4 text-[#fbfaf6] sm:p-6"
      style={
        {
          fontFamily: '"Quicksand Variable", "Instrument Sans Variable", system-ui, sans-serif',
          // The logo draws with these: an ivory sheet with a charcoal tick.
          '--primary': '251 250 246',
          '--on-primary': '15 15 14',
        } as CSSProperties
      }
    >
      {/* A faint warm light in the room, so the page is not flat black. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-40 top-1/2 size-[48rem] -translate-y-1/2 rounded-full bg-[radial-gradient(circle,rgba(196,150,110,0.16),transparent_65%)]"
      />
      <div className="login-in relative grid w-full max-w-6xl items-center gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-16 xl:gap-24">
        {/* The photo card, with a blurred copy of itself behind it as a warm glow. */}
        <div aria-hidden="true" className="relative hidden lg:block">
          <img
            src={photo}
            alt=""
            className="true-colour absolute inset-4 size-[calc(100%-2rem)] rounded-[2.5rem] object-cover opacity-70 blur-[64px] saturate-150"
          />
          <div className="relative h-[min(46rem,calc(100dvh-3rem))] overflow-hidden rounded-[2.25rem] ring-1 ring-[#fbfaf6]/10">
            <img
              src={photo}
              alt=""
              className="true-colour login-photo size-full object-cover object-[35%_center]"
            />
            <div className="absolute inset-0 bg-gradient-to-b from-[#0f0f0e]/55 via-transparent via-40% to-[#0f0f0e]/75" />
            <p className="absolute left-7 top-7 inline-flex items-center gap-2 text-[1.5rem] font-bold tracking-[-0.01em]">
              <LogoMark className="size-7" /> ClaimsFlow
            </p>
            <div className="absolute inset-x-5 bottom-5 rounded-3xl border border-[#fbfaf6]/15 bg-[#0f0f0e]/35 p-6 backdrop-blur-xl">
              <p className="text-[1.375rem] font-semibold leading-snug tracking-[-0.01em]">
                It prepares the file.
                <span className="block text-[#fbfaf6]/65">Your people decide.</span>
              </p>
              <p className="mt-4 text-[0.75rem] text-[#fbfaf6]/55">
                Central Harare. Photo: lumoplank, CC0.
              </p>
            </div>
          </div>
        </div>

        <div className="mx-auto w-full max-w-[26rem]">
          <p className="mb-10 inline-flex items-center gap-2 text-[1.4rem] font-bold lg:hidden">
            <LogoMark className="size-6" /> ClaimsFlow
          </p>
          <h1 className="text-[2.25rem] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[2.6rem]">
            Welcome back.
            <span className="block text-[#fbfaf6]/55">Sign in to your desk.</span>
          </h1>

          <div className="mt-10 flex items-center gap-3 text-[0.875rem]">
            {siteUrl && (
              <a
                href={siteUrl}
                aria-label="Back to the ClaimsFlow website"
                title="Back to the website"
                className="grid size-10 shrink-0 place-items-center rounded-full border border-[#fbfaf6]/15 bg-[#fbfaf6]/[0.04] transition-colors hover:bg-[#fbfaf6] hover:text-[#0f0f0e]"
              >
                <ArrowLeft aria-hidden="true" className="size-4" />
              </a>
            )}
            <span className="ml-auto text-[#fbfaf6]/60">Sending documents?</span>
            <a
              href="/start"
              className="rounded-full border border-[#fbfaf6]/15 px-3.5 py-1.5 font-semibold transition-colors hover:bg-[#fbfaf6] hover:text-[#0f0f0e]"
            >
              Start here
            </a>
          </div>

          <form onSubmit={submit} className="mt-6 grid gap-3">
            {error && (
              <p
                role="alert"
                className="rounded-2xl border border-[#fbfaf6]/25 bg-[#fbfaf6]/[0.06] px-4 py-3 text-[0.875rem] font-semibold"
              >
                {error}
              </p>
            )}
            {mode === 'code' ? (
              <>
                <p className="px-1 text-[0.875rem] text-[#fbfaf6]/70">Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
                <div className="relative">
                  <input id="login-code" className={field} inputMode="numeric" autoComplete="one-time-code" ref={codeInput} placeholder=" " required maxLength={11}
                    value={code} onChange={(e) => setCode(e.target.value)} />
                  <label htmlFor="login-code" className={floating}>Code</label>
                </div>
              </>
            ) : (
              <>
              <div className="relative">
                <input
                  ref={emailInput}
                  id="login-email"
                  className={field}
                  type="email"
                  autoComplete="username"
                  placeholder=" "
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <label htmlFor="login-email" className={floating}>
                  Work email
                </label>
              </div>
                {mode === 'password' && (
                  <>
                <div className="relative">
                  <input
                    id="login-password"
                    className={`${field} pr-12`}
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder=" "
                    required
                    aria-describedby="login-caps"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onKeyDown={noteCapsLock}
                    onKeyUp={noteCapsLock}
                    onBlur={() => setCapsLock(false)}
                  />
                  <label htmlFor="login-password" className={floating}>
                    Password
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                    className="absolute right-2 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-[#fbfaf6]/60 transition-colors hover:bg-[#fbfaf6]/10 hover:text-[#fbfaf6]"
                  >
                    {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                  </button>
                </div>
                <p
                  id="login-caps"
                  aria-live="polite"
                  className="-mt-1 px-1 text-[0.8125rem] font-semibold empty:hidden"
                >
                  {capsLock ? 'Caps Lock is on.' : ''}
                </p>
                  </>
                )}
                {mode === 'forgot' && sent && <p role="status" className="rounded-2xl border border-[#fbfaf6]/25 px-4 py-3 text-[0.875rem]">{sent}</p>}
              </>
            )}

            <button
              ref={submitButton}
              type="submit"
              disabled={busy}
              className="group relative mt-3 flex min-h-[3.5rem] w-full items-center justify-center rounded-full bg-gradient-to-b from-[#fbfaf6] to-[#dcdad3] px-14 text-[0.9375rem] font-semibold text-[#0f0f0e] shadow-[0_10px_40px_-12px_rgba(251,250,246,0.35)] transition-[filter] hover:brightness-105 disabled:cursor-wait disabled:opacity-70"
            >
              {mode === 'forgot' ? (busy ? 'Sending…' : 'Email me a link') : busy ? 'Signing in…' : mode === 'code' ? 'Confirm' : 'Sign in'}
              <span className="absolute right-1.5 grid size-11 place-items-center rounded-full bg-[#0f0f0e] text-[#fbfaf6] transition-transform group-hover:translate-x-0.5">
                {busy ? (
                  <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                ) : (
                  <ArrowRight aria-hidden="true" className="size-4" />
                )}
              </span>
            </button>
          </form>

          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-[0.875rem]">
            {mode === 'password' ? (
              <button type="button" className="font-semibold underline decoration-[#fbfaf6]/30 underline-offset-4 hover:decoration-[#fbfaf6]" onClick={() => { setMode('forgot'); setError(''); setSent(''); }}>
                Forgot your password?
              </button>
            ) : (
              <button type="button" className="font-semibold underline decoration-[#fbfaf6]/30 underline-offset-4 hover:decoration-[#fbfaf6]" onClick={() => { setMode('password'); setError(''); setCode(''); }}>
                Back to sign in
              </button>
            )}
          </div>

          {mode === 'password' && sso.length > 0 && (
            <div className="mt-6 grid gap-2">
              <p className="flex items-center gap-3 text-[0.75rem] uppercase tracking-wide text-[#fbfaf6]/45"><span className="h-px flex-1 bg-[#fbfaf6]/15" />or<span className="h-px flex-1 bg-[#fbfaf6]/15" /></p>
              {sso.map((p) => (
                <a key={p.id} href={`/api/sso/${p.id}/start`} className="flex min-h-12 items-center justify-center rounded-full border border-[#fbfaf6]/20 text-[0.9375rem] font-semibold transition-colors hover:bg-[#fbfaf6] hover:text-[#0f0f0e]">
                  Continue with {p.label}
                </a>
              ))}
            </div>
          )}

          <p className="mt-6 text-[0.875rem] text-[#fbfaf6]/60">
            Can't sign in?{' '}
            <a
              href={`mailto:${supportEmail}?subject=${encodeURIComponent('ClaimsFlow sign-in help')}`}
              className="font-semibold text-[#fbfaf6] underline decoration-[#fbfaf6]/30 underline-offset-4 hover:decoration-[#fbfaf6]"
            >
              Email {supportEmail}
            </a>
          </p>
          <p className="mt-6 border-t border-[#fbfaf6]/10 pt-5 text-[0.75rem] leading-relaxed text-[#fbfaf6]/45">
            For claims teams using ClaimsFlow. Sign-in attempts are recorded.
          </p>
          {siteUrl && (
            <p className="mt-2 flex gap-4 text-[0.75rem] text-[#fbfaf6]/45">
              <a
                href={`${siteUrl}/#privacy`}
                className="underline underline-offset-2 hover:text-[#fbfaf6]"
              >
                Privacy
              </a>
              <a
                href={`${siteUrl}/#terms`}
                className="underline underline-offset-2 hover:text-[#fbfaf6]"
              >
                Terms
              </a>
            </p>
          )}
        </div>
      </div>
      {splash && (
        <LiquidSplash
          x={splash.x}
          y={splash.y}
          phase={splash.phase}
          onDone={() => splashSettled.current()}
        />
      )}
    </main>
  );
}
