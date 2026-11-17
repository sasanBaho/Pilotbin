import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';

import { LegalFooter } from '../legal-links';
import { Icon } from './icons';
import { LogoMark } from './logo';
import { MenuButton, type MenuAction } from './menu-button';

/**
 * The logo on the chrome (D-127): the logo with no tile behind it (D-156), the name, and the company. With
 * `switchHref` (two or more companies, D-105) the company name is itself the link to the company
 * list, with a chevron; with one company it is plain text.
 */
export function BrandMark({
  company,
  switchHref,
  menu,
}: {
  company?: string | null;
  switchHref?: string | undefined;
  /**
   * A menu under the company name instead (owner, 2026-11-16: a Premium company's managers): the
   * other companies, and "Create a company" while there's room. Wins over `switchHref`.
   */
  menu?: readonly MenuAction[] | undefined;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-3">
      <LogoMark className="h-10 w-auto" />
      <span className="flex min-w-0 flex-col">
        <span className="text-lg leading-tight font-extrabold tracking-tight text-on-chrome">
          Pilotbin
        </span>
        {company && menu !== undefined && menu.length > 0 ? (
          <MenuButton
            label={`${company}, companies`}
            actions={menu}
            align="start"
            className="relative -my-2 self-start"
            face={
              <>
                <span className="truncate">{company}</span>
                <Icon icon={ChevronDown} className="size-4 flex-none" />
              </>
            }
            faceClassName="inline-flex min-h-11 min-w-0 items-center gap-1 text-sm text-on-chrome-muted hover:text-on-chrome"
          />
        ) : company && switchHref !== undefined ? (
          <a
            href={switchHref}
            aria-label={`${company}, switch company`}
            className="-my-2 inline-flex min-h-11 min-w-0 items-center gap-1 self-start text-sm text-on-chrome-muted underline-offset-2 hover:text-on-chrome hover:underline"
          >
            <span className="truncate">{company}</span>
            <Icon icon={ChevronDown} className="size-4 flex-none" />
          </a>
        ) : company ? (
          <span
            className="truncate text-sm text-on-chrome-muted"
            aria-label={`Company: ${company}`}
          >
            {company}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/**
 * Single-column page used by the home, sign-in and onboarding screens: the white chrome with the
 * logo (and optional account actions), then a white card on the page background. Full width on
 * phones; a centred card from 640 px (D-127).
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
      <header className="flex min-h-16 items-center justify-between gap-2 border-b border-border bg-chrome px-4 py-3 sm:px-7">
        <BrandMark />
        {headerEnd}
      </header>
      <main className="mx-auto flex w-full max-w-[440px] flex-col gap-6 px-4 py-6 sm:my-12 sm:rounded-card sm:border sm:border-border sm:bg-surface sm:p-8 sm:shadow-md">
        <h1 className="text-2xl leading-tight font-extrabold tracking-tight text-fg sm:text-3xl">
          {title}
        </h1>
        {children}
      </main>
      <LegalFooter />
    </div>
  );
}
