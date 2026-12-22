import { Button } from '@/components/Button';
import { Container } from '@/components/Container';
import { pilotBand } from '@/content/home';
import { ctas } from '@/content/site';

export function PilotBand() {
  return (
    <section id="pilot" aria-labelledby="pilot-band-title" className="pt-section">
      <Container>
        <h2 id="pilot-band-title" className="max-w-4xl text-display-lg">
          {pilotBand.title}
        </h2>
        <p className="mt-6 max-w-2xl text-lead text-muted">{pilotBand.body}</p>
        <ol className="mt-12 grid gap-x-1.5 gap-y-6 sm:grid-cols-12">
          {pilotBand.phases.map((phase, index) => (
            <li
              key={phase.label}
              style={{ gridColumn: `span ${phase.span}` }}
              className="max-sm:!col-auto"
            >
              <div
                className={index === 1 ? 'h-3 rounded-full bg-fg' : 'h-3 rounded-full bg-fg/15'}
              />
              <p className="mt-3 font-medium">{phase.label}</p>
              <p className="text-small text-muted">{phase.weeks}</p>
            </li>
          ))}
        </ol>
        <div className="mt-12 flex flex-wrap gap-3">
          <Button href="#join" size="lg" className="max-sm:w-full">
            {ctas.pilot.label}
          </Button>
          <Button href={ctas.demo.href} size="lg" variant="secondary" className="max-sm:w-full">
            {ctas.demo.label}
          </Button>
        </div>
      </Container>
    </section>
  );
}
