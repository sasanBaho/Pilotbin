'use client';

import { formatQuantity, itemStatus, type CompanyId, type ItemStatus } from '@pilotbin/shared';
import { ChevronRight, Package } from 'lucide-react';
import Link from 'next/link';
import type { Ref } from 'react';

import { Icon } from '../../../components/ui/icons';
import { StatusPill } from '../../../components/ui/status-pill';
import { companyHref } from '../../../lib/routes/company-href';
import type { ListedItem } from '../queries/item-pages';
import type { ReferenceNames } from '../queries/reference-names';

const TILE: Record<ItemStatus, string> = {
  ok: 'bg-tile-catalog text-tile-catalog-fg',
  low: 'bg-low-bg text-low-icon',
  out: 'bg-attention-tint text-attention-tint-fg',
  archived: 'bg-disabled-bg text-fg-muted',
};

/** Shared by the rows and the desktop column header. */
export const ROW_GRID =
  'lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.6fr)_1.25rem] lg:gap-4';

/**
 * One item in the list (D-079): a card on phones (the Dusk phone mock-up), a table row from
 * 1024 px. The whole row is one link to the item. Managers see "No minimum" on an active item
 * without one, since low stock isn't tracked for it.
 */
export function ItemRow({
  companyId,
  listed,
  names,
  isManager,
  linkRef,
}: {
  companyId: CompanyId;
  listed: ListedItem;
  names: ReferenceNames | null;
  isManager: boolean;
  linkRef?: Ref<HTMLAnchorElement>;
}) {
  const { id, item } = listed;
  const status = itemStatus(item);
  const category = item.categoryId === null ? undefined : names?.category[item.categoryId]?.name;
  const quantity = formatQuantity(item.quantity, item.precision);
  const noMinimum = isManager && item.status === 'active' && item.minQuantity === null;
  return (
    <li>
      <Link
        ref={linkRef}
        href={companyHref(companyId, 'item', { item: id })}
        className={`flex items-center gap-3 rounded-card border border-border bg-surface p-3.5 hover:bg-surface-sunken lg:items-center lg:rounded-none lg:border-0 lg:border-t lg:px-5 lg:py-3.5 ${ROW_GRID}`}
      >
        <span
          aria-hidden="true"
          className={`grid size-11 flex-none place-items-center rounded-control lg:hidden ${TILE[status]}`}
        >
          <Icon icon={Package} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="font-semibold break-words text-fg">{item.name}</span>
          <span className="text-sm text-fg-muted">
            {item.sku ?? 'No SKU'}
            {category !== undefined ? <span className="lg:hidden"> · {category}</span> : null}
          </span>
          <span className="flex flex-wrap items-center gap-2 lg:hidden">
            <StatusPill status={status} />
            {noMinimum ? <NoMinimum /> : null}
          </span>
        </span>
        <span className="hidden lg:block">
          {category !== undefined ? (
            <span className="inline-block rounded-tile bg-tint px-2.5 py-1 text-sm font-medium break-words text-tint-fg">
              {category}
            </span>
          ) : (
            <span className="text-sm text-fg-muted">No category</span>
          )}
        </span>
        <span className="flex flex-none flex-col items-end lg:block lg:text-left">
          <span className="text-xl leading-tight font-bold text-fg lg:text-base lg:font-semibold">
            {quantity}
            <span className="hidden lg:inline"> {item.unit}</span>
          </span>
          <span className="text-sm text-fg-muted lg:hidden">{item.unit}</span>
        </span>
        <span className="hidden flex-wrap items-center gap-2 lg:flex">
          <StatusPill status={status} />
          {noMinimum ? <NoMinimum /> : null}
        </span>
        <span aria-hidden="true" className="hidden text-fg-muted lg:block">
          <Icon icon={ChevronRight} />
        </span>
      </Link>
    </li>
  );
}

function NoMinimum() {
  return (
    <span className="rounded-full border border-dashed border-control-border px-2.5 py-0.5 text-xs font-medium text-fg-muted">
      No minimum
    </span>
  );
}
