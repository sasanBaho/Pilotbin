'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export const CARD_MESSAGES = {
  failed: "Couldn't load",
  retry: 'Try again',
} as const;

/** "1 active item", "12 active items": the number and its words, apart. */
export const plural = (n: number, one: string, many: string) => ({
  number: String(n),
  words: n === 1 ? one : many,
});

/**
 * Passes a value's words to `announce` when they change after the first (D-116): the page's polite
 * live region says "13 Active items" after a re-read; the first value, on arrival, is not said.
 */
export function useAnnounceChange(said: string | null, announce: (message: string) => void) {
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (said === null) return;
    if (previous.current !== null && previous.current !== said) announce(said);
    previous.current = said;
  }, [said, announce]);
}

/** A part that failed to load: quiet, on that part only, with Try again (≥ 44 px). */
export function RetryButton({
  label,
  onRetry,
  tone = 'surface',
}: {
  /** What failed, for screen readers: "Try again (Low stock)". */
  label: string;
  onRetry: () => void;
  /** On the dark overview card the button is outlined in its light ink. */
  tone?: 'surface' | 'hero';
}) {
  return (
    <button
      type="button"
      onClick={onRetry}
      className={`inline-flex min-h-11 flex-none items-center rounded-full px-4 text-sm font-bold ${
        tone === 'hero'
          ? 'border border-on-hero-muted text-on-hero hover:bg-hero-line'
          : 'border border-border-strong bg-surface text-fg hover:bg-surface-sunken'
      }`}
    >
      {CARD_MESSAGES.retry} <span className="sr-only">({label})</span>
    </button>
  );
}

/** A section's heading row: the title and, at the right, an optional link ("See all"). */
export function SectionTitle({
  id,
  children,
  end,
}: {
  id: string;
  children: string;
  end?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="text-lg font-extrabold tracking-tight text-fg">
        {children}
      </h2>
      {end}
    </div>
  );
}

/** "See all" and the like, beside a section's title. */
export const SEE_ALL_CLASS =
  'inline-flex min-h-11 items-center rounded-full px-2 font-bold text-link hover:bg-surface-sunken';
