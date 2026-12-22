import { Menu, X } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { ctas, mainNav, ui } from '@/content/site';
import { appUrl } from '@/lib/site';
import { Button } from './Button';
import { LiquidSplash } from './LiquidSplash';
import { Container } from './Container';
import { LanguageSwitcher } from './LanguageSwitcher';
import { Logo } from './Logo';
import { ThemeToggle } from './ThemeToggle';

/** The login page's background. The splash floods in this colour, so the page loads seamlessly. */
const loginPageColour = '#0f0f0e';

function MobileMenu({
  onClose,
  onNavigate,
  onLogin,
}: {
  onClose: () => void;
  onNavigate: () => void;
  onLogin: (event: MouseEvent<HTMLElement>) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.querySelector<HTMLElement>('a')?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key !== 'Tab' || !panel.current) return;
      const focusable = panel.current.querySelectorAll<HTMLElement>('a, button');
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const itemClass =
    'flex min-h-14 items-center border-b border-line px-2 font-display text-display-sm hover:bg-fg hover:text-canvas';

  return (
    <div
      ref={panel}
      id="mobile-menu"
      className="fixed inset-x-0 bottom-0 top-16 z-40 overflow-y-auto bg-canvas px-4 pb-8 pt-4 xl:hidden"
    >
      <nav aria-label="Mobile">
        {mainNav.map((item) => (
          <a key={item.href} href={item.href} onClick={onNavigate} className={itemClass}>
            {item.label}
          </a>
        ))}
      </nav>
      <div className="mt-6 grid gap-3">
        {appUrl && (
          <Button href={appUrl} size="lg" onClick={onLogin}>
            {ui.login}
          </Button>
        )}
        <Button
          href={ctas.demo.href}
          size="lg"
          variant={appUrl ? 'secondary' : 'primary'}
          onClick={onNavigate}
        >
          {ctas.demo.label}
        </Button>
      </div>
    </div>
  );
}

/**
 * See-through over the hero photo, then solid once the page scrolls. The links jump to sections
 * of the page.
 */
export function Navbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 24);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);
  const solid = scrolled || menuOpen;

  // Going to the login page: liquid floods from the button, then the page changes beneath it.
  const [splash, setSplash] = useState<{ x: number; y: number } | null>(null);
  const goToLogin = (event: MouseEvent<HTMLElement>) => {
    const newTab =
      event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
    if (newTab || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    setSplash({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
  };

  // Coming back with the browser's Back button can restore the page still covered. Uncover it.
  useEffect(() => {
    const uncover = (event: PageTransitionEvent) => {
      if (event.persisted) setSplash(null);
    };
    window.addEventListener('pageshow', uncover);
    return () => window.removeEventListener('pageshow', uncover);
  }, []);
  const menuButton = useRef<HTMLButtonElement>(null);

  const closeMenu = useRef(() => {
    setMenuOpen(false);
    menuButton.current?.focus();
  }).current;

  return (
    <>
      <header
        className={
          solid
            ? 'sticky top-0 z-40 border-b border-line bg-canvas/90 backdrop-blur-md transition-colors duration-300'
            : 'ink sticky top-0 z-40 border-b border-transparent !bg-transparent transition-colors duration-300'
        }
      >
        <Container className="flex h-16 items-center justify-between gap-2 xl:gap-6">
          <a href="#main" aria-label="ClaimsFlow, top of the page" className="rounded-md">
            <Logo className="max-sm:gap-1.5 max-sm:text-[1.375rem]" />
          </a>
          <nav aria-label="Main" className="hidden min-w-0 items-center gap-0.5 xl:flex">
            {mainNav.map((item) => (
              <a
                key={item.href}
                href={item.href}
                className="rounded-full px-3.5 py-2 text-small font-medium transition-colors hover:bg-fg/10"
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
            <LanguageSwitcher />
            <span className="max-[359px]:hidden">
              <ThemeToggle />
            </span>
            {appUrl ? (
              <Button href={appUrl} className="ml-2 hidden xl:inline-flex" onClick={goToLogin}>
                {ui.login}
              </Button>
            ) : (
              <Button href={ctas.demo.href} className="ml-2 hidden xl:inline-flex">
                {ctas.demo.label}
              </Button>
            )}
            <button
              ref={menuButton}
              type="button"
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              onClick={() => setMenuOpen(!menuOpen)}
              className="inline-flex size-10 items-center justify-center rounded-md hover:bg-fg hover:text-canvas xl:hidden"
            >
              {menuOpen ? (
                <X aria-hidden="true" className="size-6" />
              ) : (
                <Menu aria-hidden="true" className="size-6" />
              )}
            </button>
          </div>
        </Container>
        {menuOpen && (
          <MobileMenu
            onClose={closeMenu}
            onNavigate={() => setMenuOpen(false)}
            onLogin={goToLogin}
          />
        )}
      </header>
      {/* Outside the header: its blur would otherwise trap the full-screen splash inside the bar. */}
      {splash && (
        <LiquidSplash
          x={splash.x}
          y={splash.y}
          phase="flood"
          color={loginPageColour}
          onDone={() => window.location.assign(appUrl)}
        />
      )}
    </>
  );
}
