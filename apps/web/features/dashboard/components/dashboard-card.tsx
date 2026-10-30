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
 * A card's box (D-118): its accent's tint and 2 px edge. `compact` (the Stock row, D-124) has no
 * box of its own: a cell of the row's white card, its colour only in the small icon tile; the
 * number, then the words in muted ink (under it on a phone, beside it from 1024 px).
 */
const box = (accent: Accent, compact: boolean) =>
  compact
    ? 'flex h-full min-h-14 flex-col justify-center gap-1 px-3 py-2 lg:flex-row lg:items-center lg:justify-start lg:gap-3'
    : `flex flex-col justify-between rounded-card border-2 ${ACCENTS[accent].box} min-h-28 gap-2 px-4 py-3.5`;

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
  compact = false,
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
  compact?: boolean;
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

  const glyph = compact ? (
    <span
      className={`grid size-8 flex-none place-items-center rounded-tile border ${ACCENTS[accent].tile}`}
    >
      <Icon icon={icon} className={`size-4 ${ACCENTS[accent].icon}`} />
    </span>
  ) : (
    <Icon icon={icon} className={`size-6 flex-none ${ACCENTS[accent].icon}`} />
  );
  const words = compact ? 'text-xs leading-tight text-fg-muted sm:text-sm' : 'font-semibold';
  const hover = compact ? 'hover:bg-surface-sunken' : 'hover:brightness-95';

  if (state.status === 'error') {
    return (
      <div className={box(accent, compact)}>
        <p className={`flex items-start justify-between gap-2 ${words}`}>
          {title}
          {compact ? null : glyph}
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
      <Link href={href} className={`${box(accent, compact)} ${hover}`}>
        <span
          className={`flex gap-2 ${compact ? 'flex-row-reverse items-center justify-end' : 'items-start justify-between'}`}
        >
          <span
            aria-hidden="true"
            className={`block animate-pulse rounded-control motion-reduce:animate-none ${compact ? 'h-6 w-8 bg-surface-sunken' : 'h-9 w-14 bg-surface'}`}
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
    <Link href={href} className={`${box(accent, compact)} ${hover}`}>
      <span
        className={`flex gap-2 ${compact ? 'flex-row-reverse items-center justify-end' : 'items-start justify-between'}`}
      >
        <span
          className={`block leading-none font-bold tabular-nums ${compact ? 'text-xl text-fg' : 'text-3xl'}`}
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
