import { formatQuantity, itemStatus, type ItemDoc } from '@pilotbin/shared';
import type { ReactNode } from 'react';

import { StatusPill } from '../../../components/ui/status-pill';
import { WhereToOrder } from './order-link';

/** Beside the thumbnail (D-099): the name, large; the SKU; the status. Long names wrap. */
export function ItemTitle({ item }: { item: ItemDoc }) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <h1 className="text-2xl leading-tight font-extrabold tracking-tight [overflow-wrap:anywhere] text-fg sm:text-3xl">
        {item.name}
      </h1>
      <p className="[overflow-wrap:anywhere] text-fg-muted">{item.sku ?? 'No SKU'}</p>
      <StatusPill status={itemStatus(item)} />
    </div>
  );
}

/**
 * The stock card (D-099): the quantity with its unit and the Update button (the page's one
 * primary action) in one card; the status is under the item's name only (D-114: the second badge
 * beside Update said the same thing twice); on one row on desktop, wrapping on a phone. When the
 * item is Low or Out of stock and has an order link, "Where to order" is in the card too
 * (D-097). `update` is the StockActions button (absent on an archived item or without write
 * access); `status` its result's live region; `below` anything under the row (a notice).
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
  const order =
    state === 'low' || state === 'out' ? <WhereToOrder orderLink={item.orderLink} /> : null;
  return (
    <section
      aria-label="Stock"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="mr-auto flex flex-col">
          <span className="text-sm text-fg-muted">In stock</span>
          <span className="text-3xl leading-tight font-bold text-fg sm:text-4xl">
            {formatQuantity(item.quantity, item.precision)}{' '}
            <span className="text-lg font-semibold sm:text-xl">{item.unit}</span>
          </span>
        </div>
        {update !== null || order !== null ? (
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
            {update}
            {order}
          </div>
        ) : null}
      </div>
      {status}
      {below}
    </section>
  );
}
