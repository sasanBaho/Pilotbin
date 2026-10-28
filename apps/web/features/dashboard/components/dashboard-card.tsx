'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';

import type { CardState } from '../queries/use-card-value';

export const CARD_MESSAGES = {
  failed: "Couldn't load",
  retry: 'Try again',
} as const;

/** How a card looks: neutral, or tinted when its number asks for attention. */
export type CardTone = 'plain' | 'low' | 'out' | 'attention';

const TONES: Record<CardTone, string> = {
  plain: 'border border-border bg-surface text-fg hover:bg-surface-sunken',
  low: 'border border-low-border bg-low-bg text-low-fg hover:brightness-95',
  out: 'border border-transparent bg-out-bg text-out-fg hover:brightness-110',
  attention: 'border border-attention bg-attention-tint text-attention-tint-fg hover:brightness-95',
};

const BOX = 'flex min-h-28 flex-col justify-between gap-2 rounded-card px-4 py-3.5';

/** What a card says for its value: the number, its words, and an optional line under them. */
export interface CardText {
  number: string;
  words: string;
  detail?: string;
}

/**
 * One dashboard card (D-116): a link whose name is the number and its words ("12 active
 * items"), at least 44 px tall. Loading shows a placeholder and is said as "Loading active
 * items"; a failure is quiet, on this card only: "Couldn't load" with Try again, and no link. A
 * change of the number after the first is passed to `announce`, for the page's polite live
 * region; the first number, on arrival, is not.
 */
export function DashboardCard<T>({
  href,
  title,
  state,
  text,
  tone,
  onRetry,
  announce,
}: {
  href: string;
  /** The card's words with no number, for loading and failure ("Active items"). */
  title: string;
  state: CardState<T>;
  text: (value: T) => CardText;
  tone: (value: T) => CardTone;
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

  if (state.status === 'error') {
    return (
      <div className={`${BOX} border border-border bg-surface text-fg`}>
        <p className="font-semibold">{title}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-fg-muted">{CARD_MESSAGES.failed}</p>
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
      <Link href={href} className={`${BOX} ${TONES.plain}`}>
        <span
          aria-hidden="true"
          className="block h-9 w-14 animate-pulse rounded-control bg-surface-sunken motion-reduce:animate-none"
        />
        <span className="font-semibold">
          <span className="sr-only">Loading</span> {title}
        </span>
      </Link>
    );
  }
  return (
    <Link href={href} className={`${BOX} ${TONES[tone(state.value)]}`}>
      <span className="block text-3xl leading-none font-bold tabular-nums">{shown.number}</span>{' '}
      <span className="flex flex-col gap-0.5">
        <span className="font-semibold">{shown.words}</span>
        {shown.detail !== undefined ? (
          <span className="text-sm">
            <span className="sr-only">,</span> {shown.detail}
          </span>
        ) : null}
      </span>
    </Link>
  );
}
