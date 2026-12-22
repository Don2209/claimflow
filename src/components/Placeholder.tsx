import type { ReactNode } from 'react';

/** Off unless asked for with VITE_SHOW_PLACEHOLDERS=1, so the site never shows unfinished details. */
export const showPlaceholders = import.meta.env.VITE_SHOW_PLACEHOLDERS === '1';

/** Marks content the site owner must still supply, on the dev server only. All are listed in the README. */
export function Placeholder({ children }: { children: ReactNode }) {
  if (!showPlaceholders) return null;
  return (
    <span className="inline-block rounded-sm border border-dashed border-warn bg-warn-soft px-1.5 py-0.5 text-small text-warn">
      {children}
    </span>
  );
}
