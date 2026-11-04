'use client';

import { formatQuantity, itemStatus, type CompanyId } from '@pilotbin/shared';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import type { Ref } from 'react';

import { Icon } from '../../../components/ui/icons';
import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';
import { StatusPill } from '../../../components/ui/status-pill';
import { companyHref } from '../../../lib/routes/company-href';
import { CONFIRM_MESSAGES } from '../../confirm/confirm-messages';
import type { ListedItem } from '../queries/item-pages';
import type { ReferenceNames } from '../queries/reference-names';
import { PhotoThumb } from './photo-thumb';
import { useReadOnlyText } from '../../company/entitlement-context';
import { readOnlyText, type ReadOnlyEffect } from '../../company/read-only-text';
import { RestockBadgeView } from '../../restock/components/restock-badge';
import { restockMenuAction } from '../../restock/restock-flow';
import { restockBadge } from '../../restock/restock-messages';

/** Shared by the rows and the desktop column header. */
export const ROW_GRID =
  'lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,1.3fr)_minmax(0,1.6fr)_minmax(0,1.5fr)_2.75rem] lg:gap-4';

/** The stock bar's fill (D-132): the quantity against the minimum, in the status colours. */
const BAR: Record<ReturnType<typeof itemStatus>, string> = {
  ok: 'bg-fg-muted',
  low: 'bg-low-icon',
  out: 'bg-attention',
  archived: 'bg-fg-muted',
};

/** How full the stock bar is, as a percentage: full without a minimum, empty when out. */
export function stockPercent(quantity: number, minQuantity: number | null): number {
  if (minQuantity === null || minQuantity <= 0) return 100;
  if (quantity <= 0) return 0;
  return Math.min(100, Math.max(5, Math.round((quantity / minQuantity) * 100)));
}

/**
 * One item in the list (D-079, D-132): a row of one white list card on phones, a table row from
 * 1024 px with the stock against its minimum and a small bar, each led by the item's thumbnail or a neutral placeholder (D-094; it replaces the
 * status-coloured tile, and the status pill still says the status). The whole row is one link
 * to the item. Managers see "No minimum" on an active item without one, since low stock isn't
 * tracked for it.
 *
 * A "⋯" button sits beside the link, in the last column on desktop, when it has something in it
 * (D-098, D-111): Duplicate (an active item, in a company that can write; every member), which
 * opens Add item pre-filled; and for managers Stock count request, on an active item in a company that
 * can write, else shown off with why (archived, or read-only). Employees get no menu where
 * Duplicate isn't offered. The button is outside the link, so tapping the row still opens the
 * item.
 *
 * Archive item (D-119; "Delete item" until D-154), managers, on an active item: archives it after
 * a confirmation (hidden from the lists, its history kept, restorable from Archived). Off with
 * why in a read-only company. Never offered to employees, and never a hard delete (FR-INV-08).
 * An archived row gets nothing new.
 *
 * Restock (D-126), every member, on an active item: Report low stock, or Follow up while it is
 * reported (nothing while on order: the badge says it); off with why in a read-only company. The
 * row shows the item's restock badge ("Reported", "Ordered · Thu 5 Nov", "Overdue · …") from the
 * item document, with no read.
 */
/**
 * Archiving an item (D-154), on the Items row and the item page alike: it hides the item, keeps
 * its history, and can be undone. Never "delete" (D-151's permanent deletion is another action).
 */
export const ARCHIVE_ITEM_MESSAGES = {
  label: 'Archive item',
  title: (name: string) => `Archive “${name}”?`,
  /** With an open low-stock report, archiving cancels it (D-125). */
  body: (reported: boolean) =>
    `Archiving hides the item from your lists and keeps all its history. Its SKU stays reserved. A manager can restore it from Archived.${reported ? ' Its low-stock report will be cancelled.' : ''}`,
  busy: 'Archiving…',
  readOnly: readOnlyText('trial', 'archiving'),
  done: (name: string) =>
    `Archived “${name}”. Its history is kept, and a manager can restore it from Archived.`,
} as const;

export function rowActions({
  companyId,
  id,
  active,
  isManager,
  canWrite,
  canAdd = true,
  onAsk,
  onArchive,
  readOnly,
  restock = null,
}: {
  companyId: CompanyId;
  id: string;
  active: boolean;
  isManager: boolean;
  canWrite: boolean;
  /** Duplicate is an add (D-135): managers, and employees while "Add items" is on. */
  canAdd?: boolean;
  onAsk: () => void;
  onArchive: () => void;
  /** Report low stock or Follow up (D-126), for every member; null when none applies. */
  restock?: MenuAction | null;
  /** The read-only notice, naming why (D-120). */
  readOnly: (effect: ReadOnlyEffect) => string;
}): MenuAction[] {
  const actions: MenuAction[] = [];
  if (isManager) {
    actions.push(
      !active
        ? { label: CONFIRM_MESSAGES.ask, disabledReason: CONFIRM_MESSAGES.archived }
        : !canWrite
          ? { label: CONFIRM_MESSAGES.ask, disabledReason: readOnly('requests') }
          : { label: CONFIRM_MESSAGES.ask, onSelect: onAsk },
    );
  }
  if (restock !== null) actions.push(restock);
  if (active && canWrite && canAdd) {
    actions.push({ label: 'Duplicate', href: companyHref(companyId, 'newItem', { from: id }) });
  }
  if (isManager && active) {
    actions.push(
      canWrite
        ? { label: ARCHIVE_ITEM_MESSAGES.label, onSelect: onArchive, tone: 'danger' }
        : { label: ARCHIVE_ITEM_MESSAGES.label, disabledReason: readOnly('archiving') },
    );
  }
  return actions;
}

export function ItemRow({
  companyId,
  listed,
  names,
  isManager,
  canWrite,
  canAdd,
  onAsk,
  onArchive,
  onReport,
  onFollowUp,
  linkRef,
}: {
  companyId: CompanyId;
  listed: ListedItem;
  names: ReferenceNames | null;
  isManager: boolean;
  /** The company can write (D-068): Duplicate, and Stock count request on. */
  canWrite: boolean;
  /** This member may add items (D-135): Duplicate shows only then. */
  canAdd: boolean;
  /** A stock count request about this item (managers, D-111, D-150). */
  onAsk: (item: { id: string; name: string }) => void;
  /** Delete (archive) this item, after a confirmation (managers, D-119). */
  onArchive: (item: { id: string; name: string; reported: boolean }) => void;
  /** Report low stock, or follow up its report (D-126). */
  onReport: (listed: ListedItem) => void;
  onFollowUp: (listed: ListedItem) => void;
  linkRef?: Ref<HTMLAnchorElement>;
}) {
  const readOnly = useReadOnlyText();
  const { id, item } = listed;
  const status = itemStatus(item);
  const category = item.categoryId === null ? undefined : names?.category[item.categoryId]?.name;
  const quantity = formatQuantity(item.quantity, item.precision);
  const noMinimum = isManager && item.status === 'active' && item.minQuantity === null;
  const actions = rowActions({
    companyId,
    id,
    active: item.status === 'active',
    isManager,
    canWrite,
    canAdd,
    onAsk: () => {
      onAsk({ id, name: item.name });
    },
    onArchive: () => {
      onArchive({ id, name: item.name, reported: item.procurement.state === 'reported' });
    },
    readOnly,
    restock: restockMenuAction({
      listed,
      canWrite,
      readOnly,
      onReport: () => {
        onReport(listed);
      },
      onFollowUp: () => {
        onFollowUp(listed);
      },
    }),
  });
  const badge = restockBadge(item, Date.now());
  const menu = actions.length > 0;
  const minimum =
    item.minQuantity === null ? null : formatQuantity(item.minQuantity, item.precision);
  const chips = (
    <>
      <StatusPill status={status} />
      {badge === null ? null : <RestockBadgeView badge={badge} />}
      {noMinimum ? <NoMinimum /> : null}
    </>
  );
  return (
    <li className="relative border-t border-border first:border-t-0">
      <Link
        ref={linkRef}
        href={companyHref(companyId, 'item', { item: id })}
        className={`flex items-center gap-3 px-4 py-3 hover:bg-surface-sunken lg:px-5 ${menu ? 'pr-14 lg:pr-5' : ''} ${ROW_GRID}`}
      >
        {/* The thumbnail and the name share the first column on desktop. */}
        <span className="flex min-w-0 flex-1 items-center gap-3 lg:gap-3.5">
          <PhotoThumb photo={item.photo} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-bold break-words text-fg">{item.name}</span>
            {/* D-146: no "No SKU". The category is here on phones only (desktop has a column for
                it), so a line with no SKU is phones only, and with neither there is no line. */}
            {item.sku === undefined && category === undefined ? null : (
              <span
                data-item-meta=""
                className={`text-sm text-fg-muted ${item.sku === undefined ? 'lg:hidden' : ''}`}
              >
                {category === undefined ? null : (
                  <span className="lg:hidden">
                    {category}
                    {item.sku === undefined ? null : ' · '}
                  </span>
                )}
                {item.sku}
              </span>
            )}
            <span className="mt-1 flex flex-wrap items-center gap-1.5 lg:hidden">{chips}</span>
          </span>
        </span>
        <span className="hidden lg:block">
          {category !== undefined ? (
            <span className="inline-block rounded-full bg-tint px-2.5 py-0.5 text-sm font-semibold break-words text-tint-fg">
              {category}
            </span>
          ) : (
            <span className="text-sm text-fg-muted">No category</span>
          )}
        </span>
        <span className="flex flex-none flex-col items-end lg:gap-1.5 lg:items-start">
          <span className="text-xl leading-tight font-extrabold text-fg tabular-nums lg:text-sm lg:font-normal">
            <span className="lg:text-base lg:font-extrabold">{quantity}</span>
            <span className="hidden lg:inline"> {item.unit}</span>
            {minimum !== null ? (
              <span className="hidden text-fg-muted lg:inline"> · min {minimum}</span>
            ) : null}
          </span>
          <span className="text-sm text-fg-muted lg:hidden">{item.unit}</span>
          <span
            aria-hidden="true"
            className="hidden h-1 w-30 overflow-hidden rounded-full bg-surface-sunken lg:block"
          >
            <span
              className={`block h-full ${BAR[status]}`}
              style={{ width: `${String(stockPercent(item.quantity, item.minQuantity))}%` }}
            />
          </span>
        </span>
        <span className="hidden flex-wrap items-center gap-1.5 lg:flex">{chips}</span>
        {/* The last column: the chevron, or the space the "⋯" button sits over. */}
        <span aria-hidden="true" className="hidden text-fg-muted lg:block">
          {menu ? null : <Icon icon={ChevronRight} />}
        </span>
      </Link>
      {menu ? (
        <MenuButton
          label={`More actions for ${item.name}`}
          actions={actions}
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
