'use client';

import { formatQuantity, itemStatus, type CompanyId } from '@pilotbin/shared';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import type { Ref } from 'react';

import { Icon } from '../../../components/ui/icons';
import { MenuButton } from '../../../components/ui/menu-button';
import { StatusPill } from '../../../components/ui/status-pill';
import { companyHref } from '../../../lib/routes/company-href';
import type { ListedItem } from '../queries/item-pages';
import type { ReferenceNames } from '../queries/reference-names';
import { PhotoThumb } from './photo-thumb';

/** Shared by the rows and the desktop column header. */
export const ROW_GRID =
  'lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.6fr)_2.75rem] lg:gap-4';

/**
 * One item in the list (D-079): a card on phones (the Dusk phone mock-up), a table row from
 * 1024 px, each led by the item's thumbnail or a neutral placeholder (D-094; it replaces the
 * status-coloured tile, and the status pill still says the status). The whole row is one link
 * to the item. Managers see "No minimum" on an active item without one, since low stock isn't
 * tracked for it.
 *
 * With `canDuplicate` (an active item, in a company that can write), a "⋯" button sits beside the
 * link, in the last column on desktop, with one action: Duplicate (D-098), which opens Add item
 * pre-filled. The button is outside the link, so tapping the row still opens the item.
 */
export function ItemRow({
  companyId,
  listed,
  names,
  isManager,
  canDuplicate,
  linkRef,
}: {
  companyId: CompanyId;
  listed: ListedItem;
  names: ReferenceNames | null;
  isManager: boolean;
  canDuplicate: boolean;
  linkRef?: Ref<HTMLAnchorElement>;
}) {
  const { id, item } = listed;
  const status = itemStatus(item);
  const category = item.categoryId === null ? undefined : names?.category[item.categoryId]?.name;
  const quantity = formatQuantity(item.quantity, item.precision);
  const noMinimum = isManager && item.status === 'active' && item.minQuantity === null;
  const menu = canDuplicate && item.status === 'active';
  return (
    <li className="relative lg:last:[&>a]:rounded-b-card">
      <Link
        ref={linkRef}
        href={companyHref(companyId, 'item', { item: id })}
        className={`flex items-center gap-3 rounded-card border border-border bg-surface p-3.5 hover:bg-surface-sunken lg:items-center lg:rounded-none lg:border-0 lg:border-t lg:px-5 lg:py-3.5 ${menu ? 'pr-14 lg:pr-5' : ''} ${ROW_GRID}`}
      >
        {/* The thumbnail and the name share the first column on desktop. */}
        <span className="flex min-w-0 flex-1 items-center gap-3">
          <PhotoThumb photo={item.photo} />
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
        {/* The last column: the chevron, or the space the "⋯" button sits over. */}
        <span aria-hidden="true" className="hidden text-fg-muted lg:block">
          {menu ? null : <Icon icon={ChevronRight} />}
        </span>
      </Link>
      {menu ? (
        <MenuButton
          label={`More actions for ${item.name}`}
          actions={[{ label: 'Duplicate', href: companyHref(companyId, 'newItem', { from: id }) }]}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 lg:right-4"
        />
      ) : null}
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
