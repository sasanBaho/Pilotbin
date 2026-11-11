import { formatQuantity, itemStatus, type ItemDoc } from '@pilotbin/shared';
import type { ReactNode, Ref } from 'react';

import { StatusPill } from '../../../components/ui/status-pill';

/**
 * Beside the photo, on the item card (D-099; D-129): the name, large, and the status. No SKU
 * here since D-129 (owner): it is a row in Details. Long names wrap.
 */
export function ItemTitle({
  item,
  headingRef,
}: {
  item: ItemDoc;
  /** The page moves focus here after a scan (D-179), so the name is read first. */
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="text-[22px] leading-tight font-extrabold tracking-tight [overflow-wrap:anywhere] text-on-hero sm:text-3xl"
      >
        {item.name}
      </h1>
      <StatusPill status={itemStatus(item)} />
    </div>
  );
}

/**
 * The stock part of the dark item card (D-099, D-122; D-129): the quantity, large, with its unit
 * and, when set, its minimum and a bar of how far toward it the stock is (decorative: the words
 * say it); then the Update button, the page's one tangerine action. Screen readers hear
 * "Quantity". No "Where to order" here since D-129 (owner): the order link is in Details. The
 * page draws the card around it. `update` is the StockActions button (absent on an archived item
 * or without write access); `status` its result's live region; `below` anything under it.
 */
export function StockCard({
  item,
  update,
  status,
  below,
}: {
  item: ItemDoc;
  update: ReactNode;
  status: ReactNode;
  below?: ReactNode;
}) {
  const state = itemStatus(item);
  const min = item.minQuantity;
  const pct =
    min === null || min <= 0
      ? null
      : item.quantity <= 0
        ? 0
        : Math.max(5, Math.min(100, Math.round((item.quantity / min) * 100)));
  const bar =
    state === 'out' ? 'bg-attention' : state === 'low' ? 'bg-low-border' : 'bg-on-hero-muted';
  return (
    <section aria-label="Stock" className="flex flex-col gap-4">
      <div className="flex flex-col gap-2.5">
        <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 text-on-hero">
          <span className="sr-only">Quantity:</span>{' '}
          <span className="text-[44px] leading-none font-extrabold tracking-tight tabular-nums sm:text-[56px]">
            {formatQuantity(item.quantity, item.precision)}
          </span>{' '}
          <span className="text-lg font-semibold text-on-hero-muted">
            {item.unit}
            {min === null ? null : ` · minimum ${formatQuantity(min, item.precision)}`}
          </span>
        </p>
        {pct === null ? null : (
          <span
            aria-hidden="true"
            data-stock-bar=""
            className="block h-1.5 overflow-hidden rounded-full bg-hero-line"
          >
            <span
              className={`block h-full rounded-full ${bar}`}
              style={{ width: `${String(pct)}%` }}
            />
          </span>
        )}
      </div>
      {update === null ? null : <div className="flex flex-col sm:flex-row">{update}</div>}
      {status}
      {below}
    </section>
  );
}
