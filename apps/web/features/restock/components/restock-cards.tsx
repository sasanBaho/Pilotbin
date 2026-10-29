'use client';

import { AlarmClock, ClipboardList, Truck } from 'lucide-react';

import { Icon, type LucideIcon } from '../../../components/ui/icons';
import { ACCENTS, SectionHeading, type Accent } from '../../dashboard/components/accents';
import { CARD_MESSAGES } from '../../dashboard/components/dashboard-card';
import type { useCardValue } from '../../dashboard/queries/use-card-value';
import type { RestockCountKind } from '../queries/restock-counts';

/** Each card's words and accent (D-126): the report family's own hues, never colour alone. */
export const RESTOCK_CARDS: Record<
  RestockCountKind,
  { one: string; many: string; accent: Accent; icon: LucideIcon }
> = {
  pending: { one: 'Reported', many: 'Reported', accent: 'requests', icon: ClipboardList },
  ordered: { one: 'On order', many: 'On order', accent: 'confirm', icon: Truck },
  overdue: { one: 'Overdue', many: 'Overdue', accent: 'out', icon: AlarmClock },
};

/**
 * The dashboard's Restock section (D-126), for every member: low-stock reports waiting, orders on
 * their way, and orders past their date, each a `count()`, in the same small squares as the stock
 * cards. Not links yet: Items → Restock, where each will open its tab, comes with slice 4. Each
 * card loads, fails and retries on its own.
 */
export function RestockCards({
  counts,
}: {
  counts: Record<RestockCountKind, ReturnType<typeof useCardValue<number>>>;
}) {
  return (
    <section aria-labelledby="dashboard-restock" className="flex flex-col gap-3">
      <SectionHeading id="dashboard-restock" accent="requests" icon={ClipboardList}>
        Restock
      </SectionHeading>
      <ul className="grid max-w-72 grid-cols-3 gap-2 lg:max-w-lg lg:gap-3">
        {(Object.keys(RESTOCK_CARDS) as RestockCountKind[]).map((kind) => {
          const card = RESTOCK_CARDS[kind];
          const { state, retry } = counts[kind];
          return (
            <li key={kind} className="min-w-0">
              <div
                className={`flex aspect-square flex-col justify-between gap-0.5 rounded-card border-2 px-2 py-1.5 lg:gap-1 lg:p-3 ${ACCENTS[card.accent].soft}`}
              >
                {/* As the stock cards: the number first, the icon beside it, the words under. */}
                <span className="flex items-start justify-between gap-2">
                  {state.status === 'ready' ? (
                    <span className="block text-2xl leading-none font-bold tabular-nums lg:text-4xl">
                      {String(state.value)}
                    </span>
                  ) : state.status === 'loading' ? (
                    <span
                      aria-hidden="true"
                      className="block h-9 w-14 animate-pulse rounded-control bg-surface motion-reduce:animate-none"
                    />
                  ) : (
                    <span className="text-xs leading-tight">{CARD_MESSAGES.failed}</span>
                  )}
                  <Icon
                    icon={card.icon}
                    className={`size-5 flex-none ${ACCENTS[card.accent].icon}`}
                  />
                </span>{' '}
                {state.status === 'error' ? (
                  <button
                    type="button"
                    onClick={retry}
                    className="min-h-11 self-start rounded-control text-xs font-semibold underline underline-offset-2"
                  >
                    {CARD_MESSAGES.retry} <span className="sr-only">({card.many})</span>
                  </button>
                ) : (
                  <span className="text-xs leading-tight font-semibold lg:text-sm">
                    {state.status === 'loading' ? <span className="sr-only">Loading </span> : null}
                    {card.many}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
