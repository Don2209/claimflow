import { ChevronDown } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { privacy, terms, type LegalDocument } from '@/content/legal';
import { photos, type PhotoId } from '@/content/photos';
import { footer } from '@/content/site';

function Fold({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <details id={id} className="group">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-4 font-medium hover:underline [&::-webkit-details-marker]:hidden">
        {label}
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="max-w-prose space-y-4 pb-8 pt-2 text-small">{children}</div>
    </details>
  );
}

function Legal({ document }: { document: LegalDocument }) {
  return (
    <>
      <p className="border border-dashed border-line p-3">{document.notice}</p>
      {document.sections.map((section) => (
        <div key={section.title}>
          <h3 className="font-semibold [font-stretch:100%]">{section.title}</h3>
          <p className="mt-1">{section.body}</p>
        </div>
      ))}
    </>
  );
}

/** Privacy, terms and photo credits, opened in place. #privacy, #terms and #credits link straight to them. */
export function SmallPrint() {
  useEffect(() => {
    const openLinked = () => {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target instanceof HTMLDetailsElement) {
        target.open = true;
        target.scrollIntoView();
      }
    };
    openLinked();
    window.addEventListener('hashchange', openLinked);
    return () => window.removeEventListener('hashchange', openLinked);
  }, []);

  return (
    <div lang="en" className="divide-y divide-line self-start border-y border-line">
      <Fold id="privacy" label={footer.legal[0]}>
        <Legal document={privacy} />
      </Fold>
      <Fold id="terms" label={footer.legal[1]}>
        <Legal document={terms} />
      </Fold>
      <Fold id="credits" label={footer.legal[2]}>
        <p>No photographer named here endorses ClaimsFlow.</p>
        <ul className="space-y-3">
          {(Object.keys(photos) as PhotoId[]).map((id) => {
            const photo = photos[id];
            return (
              <li key={id}>
                <a className="text-link" href={photo.source} rel="noopener noreferrer">
                  {photo.title}
                </a>{' '}
                by {photo.author}.{' '}
                <a className="text-link" href={photo.licenceUrl} rel="noopener noreferrer">
                  {photo.licence}
                </a>
                . {photo.changes}.
              </li>
            );
          })}
        </ul>
      </Fold>
    </div>
  );
}
