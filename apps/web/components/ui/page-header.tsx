import type { ReactNode } from 'react';

import { SectionTile, type Section } from './icons';

/** A page's title with its section tile (D-078), and an optional line under it. */
export function PageHeader({
  section,
  title,
  description,
}: {
  section: Section;
  title: string;
  description?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <SectionTile section={section} className="mt-0.5 size-11 rounded-tile" />
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl leading-tight font-extrabold tracking-tight text-fg sm:text-3xl">
          {title}
        </h1>
        {description !== undefined ? <p className="text-fg-muted">{description}</p> : null}
      </div>
    </div>
  );
}
