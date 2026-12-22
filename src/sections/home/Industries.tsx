import { Check } from 'lucide-react';
import { useState } from 'react';
import { Section } from '@/components/Section';
import { industriesSection } from '@/content/home';
import { cn } from '@/lib/cn';
import { BuiltFor } from './BuiltFor';

/** Choosing an industry shows the checklist its files are held to, with one document still missing. */
export function Industries() {
  const [chosen, setChosen] = useState(0);
  const { title, lead, items, note } = industriesSection;
  const industry = items[chosen];

  return (
    <Section id="industries" title={title} lead={lead}>
      <div className="grid gap-10 lg:grid-cols-12 lg:gap-6">
        <ul className="space-y-1 self-start lg:col-span-5">
          {items.map((item, index) => (
            <li key={item.name}>
              <button
                type="button"
                aria-pressed={index === chosen}
                onClick={() => setChosen(index)}
                className={cn(
                  'flex w-full items-center justify-between rounded-2xl px-5 py-3.5 text-left text-display-sm transition-colors duration-200 focus-visible:relative sm:py-4',
                  index === chosen ? 'bg-fg text-canvas' : 'hover:bg-fg/5',
                )}
              >
                {item.name}
                <span aria-hidden="true" className="tabular text-caption opacity-60">
                  {String(index + 1).padStart(2, '0')}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div aria-live="polite" className="lg:col-span-6 lg:col-start-7">
          <div key={chosen} className="ink step-in rounded-3xl p-6 sm:p-8">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="eyebrow">Sample file checklist</p>
                <h3 className="mt-2 text-lead font-semibold">{industry.files}</h3>
              </div>
              <span className="shrink-0 rounded-full border border-line px-3 py-1 text-caption">
                1 missing
              </span>
            </div>
            <ul className="mt-6 space-y-2">
              {industry.documents.map((label, index) => {
                const missing = label === industry.missing;
                return (
                  <li
                    key={label}
                    className="flex items-center justify-between gap-4 rounded-xl border border-line px-4 py-3"
                  >
                    <span className="text-small">
                      <span className="tabular mr-3 text-muted">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      {label}
                    </span>
                    {missing ? (
                      <span className="rounded-full bg-fg px-3 py-0.5 text-caption font-semibold text-canvas">
                        Missing
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-caption text-muted">
                        <Check aria-hidden="true" className="size-3.5" />
                        Received
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="mt-6 text-right text-micro uppercase tracking-[0.18em] text-muted">
              Illustrative example
            </p>
          </div>
          <p className="mt-8 max-w-prose text-lead">{industry.catches}</p>
          <p className="mt-5">
            <a href="#book" className="text-link">
              {industry.ask}
            </a>
          </p>
          <p className="mt-5 max-w-prose text-small text-muted">{note}</p>
        </div>
      </div>
      <BuiltFor />
    </Section>
  );
}
