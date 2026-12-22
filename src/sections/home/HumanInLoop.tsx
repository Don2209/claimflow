import { Check, UserCheck } from 'lucide-react';
import { Container } from '@/components/Container';
import { ParallaxPhoto, Reveal } from '@/components/Parallax';
import { humanInLoop, securityTeaser } from '@/content/home';
import { cn } from '@/lib/cn';

/** The statement over a full-width photograph of a Harare street, which drifts as the page scrolls. */
export function HumanInLoop() {
  const columns = [
    { ...humanInLoop.prepares, Icon: Check },
    { ...humanInLoop.decides, Icon: UserCheck },
  ];
  const last = humanInLoop.statement.length - 1;
  return (
    <section aria-labelledby="human-title" className="ink pb-section">
      <ParallaxPhoto
        id="first-street"
        sizes="100vw"
        strength={18}
        className="isolate flex min-h-[min(54rem,100svh)] items-end"
      >
        <div aria-hidden="true" className="photo-scrim absolute inset-0" />
        <Container className="relative pb-16 pt-40 sm:pb-24">
          <h2 id="human-title" className="max-w-5xl text-display-xl">
            {humanInLoop.statement.map((sentence, index) => (
              <Reveal
                as="span"
                key={sentence}
                order={index}
                className={cn('block', index < last && 'text-muted')}
              >
                {sentence}{' '}
              </Reveal>
            ))}
          </h2>
        </Container>
      </ParallaxPhoto>
      <Container>
        <div className="mt-section grid gap-10 md:grid-cols-2">
          {columns.map(({ title, items, Icon }, index) => (
            <Reveal key={title} order={index}>
              <h3 className="text-display-sm">{title}</h3>
              <ul className="mt-4 space-y-2.5">
                {items.map((item) => (
                  <li key={item} className="flex items-start gap-2.5">
                    <Icon aria-hidden="true" className="mt-1 size-4 shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </Reveal>
          ))}
        </div>
        <div id="security" className="mt-14 border-t border-line pt-10 lg:mt-20">
          <h3 className="max-w-3xl text-display-md">{securityTeaser.title}</h3>
          <p className="mt-4 max-w-prose text-muted">{securityTeaser.lead}</p>
          <ul className="mt-10 grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-4">
            {securityTeaser.points.map((point, index) => (
              <Reveal as="li" order={index} key={point.title}>
                <h4 className="text-lead">{point.title}</h4>
                <p className="mt-1 text-muted">{point.body}</p>
              </Reveal>
            ))}
          </ul>
        </div>
      </Container>
    </section>
  );
}
