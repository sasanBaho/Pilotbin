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
  'lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.6fr)_2.75rem] lg:gap-4';

/**
 * One item in the list (D-079): a card on phones (the Dusk phone mock-up), a table row from
 * 1024 px, each led by the item's thumbnail or a neutral placeholder (D-094; it replaces the
 * status-coloured tile, and the status pill still says the status). The whole row is one link
 * to the item. Managers see "No minimum" on an active item without one, since low stock isn't
 * tracked for it.
 *
 * A "⋯" button sits beside the link, in the last column on desktop, when it has something in it
 * (D-098, D-111): Duplicate (an active item, in a company that can write; every member), which
 * opens Add item pre-filled; and for managers Ask to confirm, on an active item in a company that
 * can write, else shown off with why (archived, or read-only). Employees get no menu where
 * Duplicate isn't offered. The button is outside the link, so tapping the row still opens the
 * item.
 *
 * Delete item (D-119), managers, on an active item: archives it through the archive action after
 * a confirmation (the item and its history are kept; it can be restored from Archived). Off with
 * why in a read-only company. Never offered to employees, and never a hard delete (FR-INV-08).
 * An archived row gets nothing new.
 *
 * Restock (D-126), every member, on an active item: Report low stock, or Follow up while it is
 * reported (nothing while on order: the badge says it); off with why in a read-only company. The
 * row shows the item's restock badge ("Reported", "Ordered · Thu 5 Nov", "Overdue · …") from the
 * item document, with no read.
 */
export const DELETE_MESSAGES = {
  body: 'This removes the item from your lists. Its history is kept, and a manager can restore it from Archived.',
  readOnly: readOnlyText('trial', 'deleting'),
  /** Deleting a reported item cancels its report (D-125). */
  reported: 'Its low-stock report will be cancelled.',
  done: (name: string) => `Deleted “${name}”. A manager can restore it from Archived.`,
} as const;

export function rowActions({
  companyId,
  id,
  active,
  isManager,
  canWrite,
  onAsk,
  onDelete,
  readOnly,
  restock = null,
}: {
  companyId: CompanyId;
  id: string;
  active: boolean;
  isManager: boolean;
  canWrite: boolean;
  onAsk: () => void;
  onDelete: () => void;
  /** Report low stock or Follow up (D-126), for every member; null when none applies. */
  restock?: MenuAction | null;
  /** The read-only notice, naming why (D-120). */
  readOnly: (effect: ReadOnlyEffect) => string;
}): MenuAction[] {
  const actions: MenuAction[] = [];
  if (isManager) {
    actions.push(
      !active
        ? { label: 'Ask to confirm', disabledReason: CONFIRM_MESSAGES.archived }
        : !canWrite
          ? { label: 'Ask to confirm', disabledReason: readOnly('requests') }
          : { label: 'Ask to confirm', onSelect: onAsk },
    );
  }
  if (restock !== null) actions.push(restock);
  if (active && canWrite) {
    actions.push({ label: 'Duplicate', href: companyHref(companyId, 'newItem', { from: id }) });
  }
  if (isManager && active) {
    actions.push(
      canWrite
        ? { label: 'Delete item', onSelect: onDelete, tone: 'danger' }
        : { label: 'Delete item', disabledReason: readOnly('deleting') },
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
  onAsk,
  onDelete,
  onReport,
  onFollowUp,
  linkRef,
}: {
  companyId: CompanyId;
  listed: ListedItem;
  names: ReferenceNames | null;
  isManager: boolean;
  /** The company can write (D-068): Duplicate, and Ask to confirm on. */
  canWrite: boolean;
  /** Ask to confirm about this item (managers, D-111). */
  onAsk: (item: { id: string; name: string }) => void;
  /** Delete (archive) this item, after a confirmation (managers, D-119). */
  onDelete: (item: { id: string; name: string; reported: boolean }) => void;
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
    onAsk: () => {
      onAsk({ id, name: item.name });
    },
    onDelete: () => {
      onDelete({ id, name: item.name, reported: item.procurement.state === 'reported' });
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
              {badge === null ? null : <RestockBadgeView badge={badge} />}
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
          {badge === null ? null : <RestockBadgeView badge={badge} />}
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
