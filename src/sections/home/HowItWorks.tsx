import { ArrowRight } from 'lucide-react';
import { Container } from '@/components/Container';
import { Reveal } from '@/components/Parallax';
import { howItWorks, systems } from '@/content/home';
import { lang } from '@/i18n/languages';

/** Four numbered steps side by side, then where ClaimsFlow sits between the inbox and the claims system. */
export function HowItWorks() {
  const flow = [
    {
      title: systems.sources.map((source) => source.title).join(' / '),
      body: systems.sources[0].body,
    },
    systems.middle,
    systems.people,
    systems.destination,
  ];

  return (
    <section id="how" aria-labelledby="how-title" className="ink py-section">
      <Container>
        <div className="grid gap-6 lg:grid-cols-12">
          <Reveal className="lg:col-span-7">
            {lang === 'en' && <p className="eyebrow mb-5">How it works</p>}
            <h2 id="how-title" className="text-display-lg">
              {howItWorks.title}
            </h2>
          </Reveal>
          <p className="max-w-prose self-end text-lead lg:col-span-4 lg:col-start-9">
            {howItWorks.lead}
          </p>
        </div>

        <ol className="mt-14 grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:mt-20 lg:grid-cols-4">
          {howItWorks.steps.map((item, index) => (
            <Reveal as="li" order={index} key={item.title} className="border-t border-line pt-6">
              <p className="tabular font-display text-display-md">
                {String(index + 1).padStart(2, '0')}
              </p>
              <h3 className="mt-8 text-display-sm">{item.title}</h3>
              <p className="mt-3 text-small text-muted">{item.body}</p>
            </Reveal>
          ))}
        </ol>

        <div className="mt-20 grid gap-6 border-t border-line pt-12 lg:grid-cols-12">
          <div className="lg:col-span-4">
            <h3 className="text-display-md">{systems.title}</h3>
            <p className="mt-4 max-w-prose">{systems.lead}</p>
          </div>
          <ol className="grid gap-3 lg:col-span-8 lg:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr] lg:items-stretch">
            {flow.map((step, index) => (
              <li key={step.title} className="contents">
                {index > 0 && (
                  <ArrowRight
                    aria-hidden="true"
                    className="mx-auto size-5 self-center max-lg:rotate-90"
                  />
                )}
                <div
                  className={
                    index === 1
                      ? 'rounded-2xl bg-fg p-5 text-canvas'
                      : 'rounded-2xl border border-line p-5'
                  }
                >
                  <p className="font-medium">{step.title}</p>
                  <p className="mt-1 text-small opacity-70">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </Container>
    </section>
  );
}
