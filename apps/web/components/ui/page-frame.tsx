import type { ReactNode } from 'react';

/** The logo mark: the brand gradient is decorative, so it never sits behind text. */
export function BrandMark() {
  return (
    <span className="inline-flex items-center gap-2 font-bold text-fg">
      <span
        aria-hidden="true"
        className="bg-brand-gradient grid size-7 flex-none place-items-center rounded-control"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="#fff"
          strokeWidth="2.25"
          className="size-[18px]"
        >
          <path d="M4 9h16v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9Zm0 0 2-5h12l2 5M9 13h6" />
        </svg>
      </span>
      Pilotbin
    </span>
  );
}

/**
 * Single-column page used by the sign-in and onboarding screens: a thin gradient band, a header
 * with the logo (and optional account actions), and the content. Full width on phones; a
 * centred card from 640 px.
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
      <div aria-hidden="true" className="bg-brand-gradient h-1.5" />
      <header className="flex min-h-14 items-center justify-between gap-2 border-b border-border bg-surface px-4">
        <BrandMark />
        {headerEnd}
      </header>
      <main className="mx-auto flex w-full max-w-[440px] flex-col gap-6 px-4 py-6 sm:my-8 sm:rounded-card sm:border sm:border-border sm:bg-surface sm:p-8 sm:shadow-sm">
        <h1 className="text-2xl leading-tight font-bold text-fg sm:text-3xl">{title}</h1>
        {children}
      </main>
    </div>
  );
}
