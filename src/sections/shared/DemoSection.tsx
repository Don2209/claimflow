import { Suspense, lazy, type ComponentProps } from 'react';
import { Section } from '@/components/Section';

const InteractiveDemo = lazy(() =>
  import('@/demo/InteractiveDemo').then((module) => ({ default: module.InteractiveDemo })),
);

export function DemoSection({
  title,
  lead,
  tone = 'ink',
}: {
  title: string;
  lead: string;
  tone?: ComponentProps<typeof Section>['tone'];
}) {
  return (
    <Section id="try-it" tone={tone} title={title} lead={lead}>
      <Suspense
        fallback={<div className="min-h-[40rem] rounded-3xl border border-line bg-canvas" />}
      >
        <InteractiveDemo />
      </Suspense>
    </Section>
  );
}
