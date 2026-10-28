'use client';

import { formatQuantity, type CompanyId } from '@pilotbin/shared';
import Link from 'next/link';
import { useId } from 'react';

import { companyHref } from '../../../lib/routes/company-href';
import type { ListedItem } from '../../items/queries/item-pages';
import { STOCK_MESSAGES } from '../../items/stock-adjust';
import type { CardState } from '../queries/use-card-value';
import { CARD_MESSAGES } from './dashboard-card';

export const LOW_LIST_MESSAGES = {
  empty: 'Nothing is low right now.',
  loading: 'Loading low-stock items…',
  readOnly: STOCK_MESSAGES.readOnly,
} as const;

/** "See all 14", or "See all" until the Low-stock card has its number. */
export const seeAllText = (count: number | null) =>
  count === null ? 'See all' : `See all ${String(count)}`;

/**
 * The low-stock list (FR-DASH-02, D-117): the 10 lowest active low items, lowest first. Each row
 * opens the item, with its name, quantity and unit, its minimum, and "Out" at 0 or below; beside
 * it "± Update" opens the Update dialog for any member, off in a read-only company with why. "See
 * all N" opens Items → Low stock, N being the Low-stock card's number. No "Report low stock" yet
 * (Phase 6).
 */
export function LowStockList({
  companyId,
  state,
  onRetry,
  lowCount,
  canWrite,
  onUpdate,
}: {
  companyId: CompanyId;
  state: CardState<ListedItem[]>;
  onRetry: () => void;
  lowCount: number | null;
  canWrite: boolean;
  onUpdate: (listed: ListedItem) => void;
}) {
  const why = useId();
  const items = state.status === 'ready' ? state.value : [];
  return (
    <section aria-labelledby="dashboard-low" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="dashboard-low" className="text-lg font-bold text-fg">
          Low stock
        </h2>
        {items.length > 0 ? (
          <Link
            href={companyHref(companyId, 'items', { show: 'low' })}
            className="inline-flex min-h-11 items-center rounded-control px-2 font-semibold text-link hover:bg-surface-sunken"
          >
            {seeAllText(lowCount)} <span className="sr-only">low-stock items</span>
          </Link>
        ) : null}
      </div>
      {state.status === 'loading' ? (
        <p className="text-fg-muted">{LOW_LIST_MESSAGES.loading}</p>
      ) : state.status === 'error' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-fg-muted">{CARD_MESSAGES.failed}</p>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-control border border-border-strong bg-surface px-3 text-sm font-semibold text-fg hover:bg-surface-sunken"
          >
            {CARD_MESSAGES.retry} <span className="sr-only">(Low stock)</span>
          </button>
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-card border border-dashed border-border-strong bg-surface p-4 text-fg">
          {LOW_LIST_MESSAGES.empty}
        </p>
      ) : (
        <>
          {!canWrite ? (
            <p id={why} className="text-sm text-fg-muted">
              {LOW_LIST_MESSAGES.readOnly}
            </p>
          ) : null}
          <ul
            aria-label="Low-stock items"
            className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface"
          >
            {items.map((listed) => (
              <LowRow
                key={listed.id}
                companyId={companyId}
                listed={listed}
                canWrite={canWrite}
                why={why}
                onUpdate={onUpdate}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function LowRow({
  companyId,
  listed,
  canWrite,
  why,
  onUpdate,
}: {
  companyId: CompanyId;
  listed: ListedItem;
  canWrite: boolean;
  why: string;
  onUpdate: (listed: ListedItem) => void;
}) {
  const { item } = listed;
  const amount = (n: number) => `${formatQuantity(n, item.precision)} ${item.unit}`;
  const out = item.quantity <= 0;
  return (
    <li className="flex items-center gap-2 px-2 py-1.5">
      <Link
        href={companyHref(companyId, 'item', { item: listed.id })}
        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-control px-2 hover:bg-surface-sunken"
      >
        <span className="truncate font-semibold text-fg">{item.name}</span>
        <span className="flex flex-wrap items-center gap-x-2 text-sm text-fg-muted">
          <span>
            {amount(item.quantity)}
            {item.minQuantity === null ? '' : ` · minimum ${amount(item.minQuantity)}`}
          </span>
          {out ? (
            <span className="rounded-full bg-out-bg px-2 text-xs font-semibold text-out-fg">
              Out
            </span>
          ) : null}
        </span>
      </Link>
      <button
        type="button"
        disabled={!canWrite}
        aria-describedby={canWrite ? undefined : why}
        onClick={() => {
          onUpdate(listed);
        }}
        className="inline-flex min-h-11 flex-none items-center rounded-control border border-border-strong bg-surface px-3 text-sm font-semibold text-fg hover:enabled:bg-surface-sunken disabled:cursor-not-allowed disabled:bg-disabled-bg disabled:text-disabled-fg"
      >
        <span aria-hidden="true" className="mr-1 font-bold">
          ±
        </span>
        Update <span className="sr-only">{item.name}</span>
      </button>
    </li>
  );
}
