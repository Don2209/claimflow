import { builtFor } from '@/content/home';

/** What claims paperwork is really like, under whichever list of documents comes before it. */
export function BuiltFor() {
  return (
    <div className="mt-section grid gap-x-6 gap-y-10 border-t border-line pt-10 sm:grid-cols-2 lg:grid-cols-3">
      <div>
        <h3 className="text-display-md">{builtFor.title}</h3>
        <p className="mt-4 max-w-sm text-muted">{builtFor.lead}</p>
      </div>
      {Object.values(builtFor.items).map(({ title, body }) => (
        <div key={title}>
          <h4 className="text-display-sm">{title}</h4>
          <p className="mt-2 max-w-sm text-muted">{body}</p>
        </div>
      ))}
    </div>
  );
}
