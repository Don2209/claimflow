import { m, useScroll, useTransform } from 'framer-motion';
import { useRef } from 'react';
import { Helmet } from 'react-helmet-async';
import { Button } from '@/components/Button';
import { Container } from '@/components/Container';
import { Reveal } from '@/components/Parallax';
import { Photo, photoSrcSet } from '@/components/Photo';
import { hero, heroFacts } from '@/content/home';
import { ctas } from '@/content/site';
import { lang } from '@/i18n/languages';
import { useReducedMotionPreference } from '@/lib/motion';

const heroSizes = '100vw';

/** A full-screen photograph of central Harare behind a centred headline, then a row of plain facts. */
export function Hero() {
  const banner = useRef<HTMLDivElement>(null);
  const still = useReducedMotionPreference();
  // 0 with the banner at the top of the window, 1 once it has scrolled away.
  const { scrollYProgress } = useScroll({ target: banner, offset: ['start start', 'end start'] });
  const photoY = useTransform(scrollYProgress, [0, 1], ['0%', '35%']);
  const photoScale = useTransform(scrollYProgress, [0, 1], [1, 1.12]);
  const wordsY = useTransform(scrollYProgress, [0, 0.7], [0, -110]);
  const wordsOpacity = useTransform(scrollYProgress, [0, 0.6], [1, 0]);

  return (
    <section aria-labelledby="hero-title">
      <Helmet>
        <link
          rel="preload"
          as="image"
          imageSrcSet={photoSrcSet('jacaranda-tower')}
          imageSizes={heroSizes}
        />
      </Helmet>
      <div ref={banner} className="ink relative isolate -mt-16 overflow-hidden">
        <m.div
          className="absolute inset-0 -z-20 origin-top"
          style={still ? undefined : { y: photoY, scale: photoScale }}
        >
          <Photo
            id="jacaranda-tower"
            alt=""
            sizes={heroSizes}
            priority
            className="size-full object-cover object-[60%_center]"
          />
        </m.div>
        <div aria-hidden="true" className="hero-wash absolute inset-0 -z-10" />
        <m.div style={still ? undefined : { y: wordsY, opacity: wordsOpacity }}>
          <Container className="flex min-h-[max(36rem,100svh)] flex-col items-center justify-center pb-20 pt-32 text-center">
            {lang === 'en' && <p className="eyebrow mb-6 !text-fg/85">Claims documentation for insurers</p>}
            <h1 id="hero-title" className="max-w-[16ch] text-display-xl">
              {hero.title}
            </h1>
            <p className="mt-6 max-w-[40rem] text-lead">{hero.sub}</p>
            <div className="mt-10 flex flex-col gap-3 max-sm:w-full sm:flex-row">
              <Button href={ctas.demo.href} size="lg">
                {ctas.demo.label}
              </Button>
              <Button href="#how" size="lg" variant="secondary">
                {heroFacts.how}
              </Button>
            </div>
          </Container>
        </m.div>
      </div>
      <Container>
        <ul className="grid gap-x-8 gap-y-8 py-12 sm:grid-cols-2 lg:grid-cols-4 lg:py-14">
          {heroFacts.items.map((fact, index) => (
            <Reveal as="li" order={index} key={fact.title} className="border-t border-line pt-5">
              <p className="tabular text-caption text-muted">
                {String(index + 1).padStart(2, '0')}
              </p>
              <p className="mt-3 font-display text-display-sm">{fact.title}</p>
              <p className="mt-2 text-small text-muted">{fact.body}</p>
            </Reveal>
          ))}
        </ul>
      </Container>
    </section>
  );
}
