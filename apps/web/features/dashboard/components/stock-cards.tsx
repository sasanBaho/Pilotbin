'use client';

import type { CompanyId, ItemCountKind } from '@pilotbin/shared';
import { Plus } from 'lucide-react';
import Link from 'next/link';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { DEFAULT_PARAMS, listParamsQuery, type ItemShow } from '../../items/list-params';
import type { useCardValue } from '../queries/use-card-value';
import { DashboardCard, type CardTone } from './dashboard-card';

export const DASHBOARD_MESSAGES = {
  noItems: 'No items yet.',
} as const;

/** "1 active item", "12 active items". */
const plural = (n: number, one: string, many: string) => ({
  number: String(n),
  words: n === 1 ? one : many,
});

/** Each count card: its words, and the Items list it opens (the list its count filters). */
export const ITEM_CARDS: Record<
  ItemCountKind,
  { one: string; many: string; show: ItemShow; tone: CardTone }
> = {
  active: { one: 'Active item', many: 'Active items', show: 'all', tone: 'plain' },
  low: { one: 'Low-stock item', many: 'Low-stock items', show: 'low', tone: 'low' },
  out: { one: 'Out-of-stock item', many: 'Out-of-stock items', show: 'out', tone: 'out' },
};

/**
 * The stock cards (D-116): active, low-stock and out-of-stock items, each a `count()` and a link
 * to that Items list; "No items yet." with Add item when there are none and the company can write.
 */
export function StockCards({
  companyId,
  counts,
  empty,
  announce,
}: {
  companyId: CompanyId;
  counts: Record<ItemCountKind, ReturnType<typeof useCardValue<number>>>;
  empty: boolean;
  announce: (message: string) => void;
}) {
  return (
    <section aria-labelledby="dashboard-stock" className="flex flex-col gap-3">
      <h2 id="dashboard-stock" className="text-lg font-bold text-fg">
        Stock
      </h2>
      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {(Object.keys(ITEM_CARDS) as ItemCountKind[]).map((kind) => {
          const card = ITEM_CARDS[kind];
          const { state, retry } = counts[kind];
          return (
            <li key={kind} className={kind === 'active' ? 'col-span-2 lg:col-span-1' : ''}>
              <DashboardCard
                href={companyHref(
                  companyId,
                  'items',
                  listParamsQuery({ ...DEFAULT_PARAMS, show: card.show }),
                )}
                title={card.many}
                state={state}
                text={(n) => plural(n, card.one, card.many)}
                tone={(n) => (n > 0 ? card.tone : 'plain')}
                onRetry={retry}
                announce={announce}
              />
            </li>
          );
        })}
      </ul>
      {empty ? (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-dashed border-border-strong bg-surface p-4">
          <p className="text-fg">{DASHBOARD_MESSAGES.noItems}</p>
          <Link
            href={companyHref(companyId, 'newItem')}
            className="inline-flex min-h-11 items-center gap-2 rounded-control bg-attention px-4 font-bold text-on-attention hover:bg-attention-hover"
          >
            <Icon icon={Plus} strokeWidth={2.4} />
            Add item
          </Link>
        </div>
      ) : null}
    </section>
  );
}
