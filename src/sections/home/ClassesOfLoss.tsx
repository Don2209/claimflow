import { Check } from 'lucide-react';
import { Photo } from '@/components/Photo';
import { Section } from '@/components/Section';
import { Tabs } from '@/components/Tabs';
import { classes } from '@/content/home';
import type { PhotoId } from '@/content/photos';
import { BuiltFor } from './BuiltFor';

const groupPhotos: PhotoId[] = ['kombis', 'flood-aerial', 'maize'];

export function ClassesOfLoss() {
  return (
    <Section title={classes.title} lead={classes.lead} tone="surface">
      <Tabs
        large
        label={classes.title}
        items={classes.groups.map(({ title, items }, index) => ({
          id: String(index),
          label: title,
          content: (
            <div className="grid gap-8 lg:grid-cols-12 lg:items-center lg:gap-6">
              <Photo
                id={groupPhotos[index]}
                sizes="(min-width: 1024px) 55vw, 100vw"
                className="aspect-[3/2] w-full object-cover lg:col-span-7"
              />
              <div className="lg:col-span-4 lg:col-start-9">
                <ul className="divide-y divide-line border-y border-line text-lead">
                  {items.map((item) => (
                    <li key={item} className="flex items-center gap-3 py-3">
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary">
                        <Check aria-hidden="true" strokeWidth={3} className="size-3.5" />
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ),
        }))}
      />
      <BuiltFor />
    </Section>
  );
}
