'use client';

import type { CompanyId, ItemCountKind } from '@pilotbin/shared';
import { ListTodo } from 'lucide-react';
import Link from 'next/link';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { DEFAULT_PARAMS, listParamsQuery, type ItemShow } from '../../items/list-params';
import type { CardState, useCardValue } from '../queries/use-card-value';
import { CARD_MESSAGES, plural, RetryButton, useAnnounceChange } from './dashboard-card';

export const DASHBOARD_MESSAGES = {
  noItems: 'No items yet.',
  caughtUp: 'All caught up',
  loadingTodo: 'Checking what needs you…',
} as const;

/** "1 thing needs you", "4 things need you". */
export const needsYouText = (n: number) =>
  n === 0
    ? DASHBOARD_MESSAGES.caughtUp
    : `${String(n)} ${n === 1 ? 'thing needs' : 'things need'} you`;

/**
 * Each count (D-116): its words, the Items list it opens (the list its count filters), and the
 * dot beside its number (decorative: the words say it).
 */
export const ITEM_CARDS: Record<
  ItemCountKind,
  { one: string; many: string; show: ItemShow; dot: string | null }
> = {
  active: { one: 'Active item', many: 'Active items', show: 'all', dot: null },
  low: { one: 'Low-stock item', many: 'Low-stock items', show: 'low', dot: 'bg-low-border' },
  out: { one: 'Out-of-stock item', many: 'Out-of-stock items', show: 'out', dot: 'bg-attention' },
};

/**
 * The overview card (D-126, carrying D-116's stock counts): the one dark block on the page. Its
 * headline says how many things need the person (the To do list's rows; `needsYou` is null while
 * they load), and under it the active, low-stock and out-of-stock counts, each a `count()` and a
 * link to that Items list ("12 Active items"). Each count loads, fails and retries on its own.
 */
export function OverviewCard({
  companyId,
  counts,
  needsYou,
  announce,
}: {
  companyId: CompanyId;
  counts: Record<ItemCountKind, ReturnType<typeof useCardValue<number>>>;
  needsYou: number | null;
  announce: (message: string) => void;
}) {
  return (
    <section
      aria-labelledby="dashboard-stock"
      className="flex flex-col justify-between gap-6 rounded-card bg-hero p-5 text-on-hero shadow-md lg:p-6"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-attention px-2.5 py-1 text-xs font-extrabold text-on-attention">
            <Icon icon={ListTodo} className="size-3.5" strokeWidth={2.6} />
            Today
          </span>
          <h2 id="dashboard-stock" className="text-sm font-semibold text-on-hero-muted">
            Stock
          </h2>
        </div>
        <p className="text-2xl leading-tight font-extrabold tracking-tight lg:text-3xl">
          {needsYou === null ? (
            <span className="text-on-hero-muted">{DASHBOARD_MESSAGES.loadingTodo}</span>
          ) : (
            needsYouText(needsYou)
          )}
        </p>
      </div>
      <ul className="grid grid-cols-3 border-t border-hero-line pt-4">
        {(Object.keys(ITEM_CARDS) as ItemCountKind[]).map((kind, index) => (
          <li
            key={kind}
            className={`min-w-0 ${index === 0 ? 'pr-2' : 'border-l border-hero-line px-3'}`}
          >
            <StatLink
              companyId={companyId}
              kind={kind}
              state={counts[kind].state}
              onRetry={counts[kind].retry}
              announce={announce}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One count: a link named by its number and words ("12 Active items"), at least 44 px tall.
 * Loading shows a placeholder and is said as "Loading Active items"; a failure is quiet, on this
 * count only: "Couldn't load" with Try again, and no link. A change after the first number is
 * said politely (`announce`).
 */
function StatLink({
  companyId,
  kind,
  state,
  onRetry,
  announce,
}: {
  companyId: CompanyId;
  kind: ItemCountKind;
  state: CardState<number>;
  onRetry: () => void;
  announce: (message: string) => void;
}) {
  const card = ITEM_CARDS[kind];
  const shown = state.status === 'ready' ? plural(state.value, card.one, card.many) : null;
  useAnnounceChange(shown === null ? null : `${shown.number} ${shown.words}`, announce);
  const href = companyHref(
    companyId,
    'items',
    listParamsQuery({ ...DEFAULT_PARAMS, show: card.show }),
  );
  const dot =
    card.dot === null ? null : (
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${card.dot}`} />
    );

  if (state.status === 'error') {
    return (
      <div className="flex flex-col items-start gap-1">
        <p className="text-xs text-on-hero-muted">
          {card.many}: {CARD_MESSAGES.failed}
        </p>
        <RetryButton label={card.many} onRetry={onRetry} tone="hero" />
      </div>
    );
  }
  return (
    <Link
      href={href}
      className="-m-1 flex min-h-11 flex-col gap-0.5 rounded-control p-1 hover:bg-hero-line"
    >
      {shown === null ? (
        <>
          <span
            aria-hidden="true"
            className="block h-7 w-10 animate-pulse rounded-tile bg-hero-line motion-reduce:animate-none"
          />
          <span className="text-xs leading-tight text-on-hero-muted lg:text-sm">
            <span className="sr-only">Loading</span> {card.many}
          </span>
        </>
      ) : (
        <>
          <span className="flex items-center gap-2 text-2xl leading-none font-extrabold tabular-nums lg:text-3xl">
            {shown.number}
            {dot}
          </span>{' '}
          <span className="text-xs leading-tight text-on-hero-muted lg:text-sm">{shown.words}</span>
        </>
      )}
    </Link>
  );
}
