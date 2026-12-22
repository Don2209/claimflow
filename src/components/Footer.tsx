import { contact, footer, mainNav, placeholderText } from '@/content/site';
import { Container } from './Container';
import { Logo } from './Logo';
import { SmallPrint } from './SmallPrint';
import { ParallaxPhoto } from './Parallax';
import { Placeholder } from './Placeholder';

export function Footer() {
  return (
    <footer className="ink border-t border-line">
      <ParallaxPhoto id="jacaranda-wide" sizes="100vw" strength={20} className="isolate">
        <div aria-hidden="true" className="photo-scrim absolute inset-0" />
        <Container className="relative pb-10 pt-40 sm:pt-56">
          <p className="text-display-lg">{footer.madeIn}</p>
        </Container>
      </ParallaxPhoto>
      <Container className="py-14 sm:py-16">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.3fr_0.7fr_2fr] lg:gap-12">
          <div className="max-w-sm">
            <Logo />
            <p className="mt-4 text-small text-muted">{footer.blurb}</p>
            <ul className="mt-5 space-y-2 text-small">
              <li>
                <a className="text-link" href={`mailto:${contact.email}`}>
                  {contact.email}
                </a>
              </li>
              <li className="empty:hidden">
                {contact.linkedinUrl ? (
                  <a className="text-link" href={contact.linkedinUrl} rel="noopener noreferrer">
                    LinkedIn
                  </a>
                ) : (
                  <Placeholder>{placeholderText.linkedin}</Placeholder>
                )}
              </li>
            </ul>
          </div>
          <nav aria-label="Footer">
            <ul className="space-y-2.5 text-small">
              {mainNav.map((item) => (
                <li key={item.href}>
                  <a href={item.href} className="underline-offset-4 hover:underline">
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="sm:col-span-2 lg:col-span-1">
            <SmallPrint />
          </div>
        </div>
        <div className="mt-12 space-y-2 border-t border-line pt-6 text-caption text-muted">
          <p className="max-w-3xl">{footer.disclosure}</p>
          <p>{footer.company}</p>
        </div>
      </Container>
    </footer>
  );
}
