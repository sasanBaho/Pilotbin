import { ChevronDown, Package } from 'lucide-react';
import type { ReactNode } from 'react';

import { Icon } from './icons';

/**
 * The logo on the navy header: a white tile with the blue box, the name, and the company. With
 * `switchHref` (two or more companies, D-105) the company name is itself the link to the company
 * list, with a chevron; with one company it is plain text.
 */
export function BrandMark({
  company,
  switchHref,
}: {
  company?: string | null;
  switchHref?: string | undefined;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-3">
      <span
        aria-hidden="true"
        className="grid size-9 flex-none place-items-center rounded-control bg-brand-tile text-brand-tile-fg"
      >
        <Icon icon={Package} className="size-5" strokeWidth={2} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="text-lg leading-tight font-bold text-on-navy">Pilotbin</span>
        {company && switchHref !== undefined ? (
          <a
            href={switchHref}
            aria-label={`${company}, switch company`}
            className="-my-2 inline-flex min-h-11 min-w-0 items-center gap-1 self-start text-sm text-on-navy-muted underline-offset-2 hover:text-on-navy hover:underline"
          >
            <span className="truncate">{company}</span>
            <Icon icon={ChevronDown} className="size-4 flex-none" />
          </a>
        ) : company ? (
          <span className="truncate text-sm text-on-navy-muted" aria-label={`Company: ${company}`}>
            {company}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/**
 * Single-column page used by the home, sign-in and onboarding screens: the navy header with the
 * logo (and optional account actions), then a white card on the page background. Full width on
 * phones; a centred card from 640 px.
 */
export function PageFrame({
  title,
  headerEnd,
  children,
}: {
  title: string;
  headerEnd?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex min-h-16 items-center justify-between gap-2 bg-navy px-4 py-3 sm:px-7">
        <BrandMark />
        {headerEnd}
      </header>
      <main className="mx-auto flex w-full max-w-[440px] flex-col gap-6 px-4 py-6 sm:my-10 sm:rounded-card sm:border sm:border-border sm:bg-surface sm:p-8 sm:shadow-md">
        <h1 className="text-2xl leading-tight font-bold text-fg sm:text-3xl">{title}</h1>
        {children}
      </main>
    </div>
  );
}
