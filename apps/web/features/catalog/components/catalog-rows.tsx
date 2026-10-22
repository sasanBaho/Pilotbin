import type { ReactNode } from 'react';

/** One entry of a catalog list: its name, a detail line, and its actions. */
export function CatalogRow({
  name,
  line,
  archived = false,
  children,
}: {
  name: string;
  line?: string | undefined;
  archived?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      className={`flex flex-col gap-3 rounded-control border border-border p-4 sm:flex-row sm:items-center ${
        archived ? 'bg-surface-sunken' : 'bg-surface'
      }`}
    >
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold break-words text-fg">{name}</span>
        {line !== undefined ? (
          <span className="text-sm break-words whitespace-pre-line text-fg-muted">{line}</span>
        ) : null}
      </div>
      {/* Two actions side by side even on phones, so a row stays short. */}
      <div className={archived ? 'flex flex-col sm:flex-row' : 'grid grid-cols-2 gap-2 sm:flex'}>
        {children}
      </div>
    </li>
  );
}

/** The folded "Archived (n)" list under a catalog list. */
export function ArchivedSection({
  count,
  listLabel,
  children,
}: {
  count: number;
  listLabel: string;
  children: ReactNode;
}) {
  return (
    <details className="group flex flex-col gap-2">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 font-semibold text-fg [&::-webkit-details-marker]:hidden">
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className="size-5 flex-none group-open:rotate-90"
        >
          <path
            fillRule="evenodd"
            d="M7.2 14.8a.75.75 0 0 1 0-1.06L10.94 10 7.2 6.27a.75.75 0 1 1 1.06-1.06l4.27 4.26a.75.75 0 0 1 0 1.06l-4.27 4.27a.75.75 0 0 1-1.06 0Z"
          />
        </svg>
        Archived ({count})
      </summary>
      <ul aria-label={listLabel} className="mt-2 flex flex-col gap-2">
        {children}
      </ul>
    </details>
  );
}
