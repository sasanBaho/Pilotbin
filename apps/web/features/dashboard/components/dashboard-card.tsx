'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';

import { Icon, type LucideIcon } from '../../../components/ui/icons';
import type { CardState } from '../queries/use-card-value';
import { ACCENTS, type Accent } from './accents';

export const CARD_MESSAGES = {
  failed: "Couldn't load",
  retry: 'Try again',
} as const;

/**
 * A card's box (D-118): its accent's tint and 2 px edge. `square` (the stock cards) keeps it
 * square at every width, small (about 88 px on phones, 160 px on desktop); the number is the
 * largest thing in it, the words under it.
 */
const box = (accent: Accent, square: boolean) =>
  `flex flex-col justify-between rounded-card border-2 ${square ? ACCENTS[accent].soft : ACCENTS[accent].box} ${
    // Phones: room for a three-line label in a wide font (Linux's DejaVu Sans) inside the
    // 2 px border of a ~90 px square; journey 16 checks it with a wide font.
    square ? 'aspect-square gap-0.5 px-2 py-1.5 lg:gap-1 lg:p-3' : 'min-h-28 gap-2 px-4 py-3.5'
  }`;

/** What a card says for its value: the number, its words, and an optional line under them. */
export interface CardText {
  number: string;
  words: string;
  detail?: string;
}

/**
 * One dashboard card (D-116): a link whose name is the number and its words ("12 active
 * items"), at least 44 px tall, in its accent with its icon (D-118; the icon is decorative). Loading shows a placeholder and is said as "Loading active
 * items"; a failure is quiet, on this card only: "Couldn't load" with Try again, and no link. A
 * change of the number after the first is passed to `announce`, for the page's polite live
 * region; the first number, on arrival, is not.
 */
export function DashboardCard<T>({
  href,
  title,
  state,
  text,
  accent,
  icon,
  square = false,
  onRetry,
  announce,
}: {
  href: string;
  /** The card's words with no number, for loading and failure ("Active items"). */
  title: string;
  state: CardState<T>;
  text: (value: T) => CardText;
  accent: Accent;
  icon: LucideIcon;
  square?: boolean;
  onRetry: () => void;
  announce: (message: string) => void;
}) {
  const shown = state.status === 'ready' ? text(state.value) : null;
  const said = shown === null ? null : `${shown.number} ${shown.words}`;
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (said === null) return;
    if (previous.current !== null && previous.current !== said) announce(said);
    previous.current = said;
  }, [said, announce]);

  const glyph = (
    <Icon
      icon={icon}
      className={`flex-none ${square ? 'size-5' : 'size-6'} ${ACCENTS[accent].icon}`}
    />
  );
  const words = square ? 'text-xs leading-tight font-semibold lg:text-sm' : 'font-semibold';

  if (state.status === 'error') {
    return (
      <div className={box(accent, square)}>
        <p className={`flex items-start justify-between gap-2 ${words}`}>
          {title}
          {glyph}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-1">
          <p className="text-sm">{CARD_MESSAGES.failed}</p>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-control border border-border-strong bg-surface px-3 text-sm font-semibold text-fg hover:bg-surface-sunken"
          >
            {CARD_MESSAGES.retry} <span className="sr-only">({title})</span>
          </button>
        </div>
      </div>
    );
  }
  if (shown === null || state.status !== 'ready') {
    return (
      <Link href={href} className={`${box(accent, square)} hover:brightness-95`}>
        <span className="flex items-start justify-between gap-2">
          <span
            aria-hidden="true"
            className="block h-9 w-14 animate-pulse rounded-control bg-surface motion-reduce:animate-none"
          />
          {glyph}
        </span>
        <span className={words}>
          <span className="sr-only">Loading</span> {title}
        </span>
      </Link>
    );
  }
  return (
    <Link href={href} className={`${box(accent, square)} hover:brightness-95`}>
      <span className="flex items-start justify-between gap-2">
        <span
          className={`block leading-none font-bold tabular-nums ${square ? 'text-2xl lg:text-4xl' : 'text-3xl'}`}
        >
          {shown.number}
        </span>
        {glyph}
      </span>{' '}
      <span className="flex flex-col gap-0.5">
        <span className={words}>{shown.words}</span>
        {shown.detail !== undefined ? (
          <span className="text-sm">
            <span className="sr-only">,</span> {shown.detail}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
