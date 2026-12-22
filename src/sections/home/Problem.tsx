import { Container } from '@/components/Container';
import { ParallaxPhoto, Reveal } from '@/components/Parallax';
import { problem } from '@/content/home';
import { lang } from '@/i18n/languages';

/** The heading and a photograph on one side, the three problems as numbered points on the other. */
export function Problem() {
  return (
    <section aria-labelledby="problem-title" className="py-section">
      <Container className="grid gap-12 lg:grid-cols-12 lg:gap-6">
        <div className="lg:col-span-5">
          <Reveal>
            {lang === 'en' && <p className="eyebrow mb-5">The problem</p>}
            <h2 id="problem-title" className="text-display-lg">
              {problem.title}
            </h2>
          </Reveal>
          <ParallaxPhoto
            id="sign"
            sizes="(min-width: 1024px) 36vw, 100vw"
            strength={14}
            className="mt-10 aspect-[4/3] w-full rounded-3xl"
          />
        </div>
        <ol className="self-end border-t border-line lg:col-span-6 lg:col-start-7">
          {problem.cards.map((card, index) => (
            <Reveal
              as="li"
              order={index}
              key={card.title}
              className="grid grid-cols-[3rem_minmax(0,1fr)] border-b border-line py-8 sm:grid-cols-[4.5rem_minmax(0,1fr)]"
            >
              <span className="tabular pt-1.5 text-caption">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div>
                <h3 className="text-display-sm">{card.title}</h3>
                <p className="mt-3 max-w-prose">{card.body}</p>
              </div>
            </Reveal>
          ))}
        </ol>
      </Container>
    </section>
  );
}
