'use client';

import { formatQuantity, type CompanyId } from '@pilotbin/shared';
import { AlarmClock, ClipboardList, TrendingDown, Truck } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';

import { Icon, PlusMinusIcon, type LucideIcon } from '../../../components/ui/icons';
import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';
import { restockChip } from '../../restock/restock-messages';
import { companyHref } from '../../../lib/routes/company-href';
import type { ListedItem } from '../../items/queries/item-pages';
import { STOCK_MESSAGES } from '../../items/stock-adjust';
import type { CardState } from '../queries/use-card-value';
import { SectionHeading, StatusChip, type Accent } from './accents';
import { CARD_MESSAGES } from './dashboard-card';
import { useReadOnlyText } from '../../company/entitlement-context';

/**
 * The restock chip's accent and icon (D-126): each state its own hue and a decorative icon
 * (a clipboard, a truck, an alarm clock); the words say it.
 */
const CHIP: Record<'reported' | 'ordered' | 'overdue', { accent: Accent; icon: LucideIcon }> = {
  reported: { accent: 'requests', icon: ClipboardList },
  ordered: { accent: 'confirm', icon: Truck },
  overdue: { accent: 'out', icon: AlarmClock },
};

export const LOW_LIST_MESSAGES = {
  empty: 'Nothing is low right now.',
  loading: 'Loading low-stock items…',
  readOnly: STOCK_MESSAGES.readOnly,
} as const;

/**
 * The low-stock list (FR-DASH-02, D-117): the 10 lowest active low items, lowest first. Each row
 * opens the item, with its name, quantity and unit, its minimum, and a chip: "Out" at 0 or below,
 * else "Low" (D-118); beside
 * it "+ / − Update" (D-119) opens the Update dialog for any member, off in a read-only company with why. "See
 * all" opens Items → Low stock (no number since D-121: the card counts in-stock low items only,
 * this list and that one show out-of-stock items too, marked Out). Restock (D-126): beside "Low"
 * or "Out", a chip of the same size says "Reported", "On order" or "Overdue" when one applies, and
 * a "⋯" beside Update has Report low stock, or Follow up while reported.
 */
export function LowStockList({
  companyId,
  state,
  onRetry,
  canWrite,
  onUpdate,
  restockAction,
}: {
  companyId: CompanyId;
  state: CardState<ListedItem[]>;
  onRetry: () => void;
  canWrite: boolean;
  onUpdate: (listed: ListedItem) => void;
  /** Report low stock or Follow up for the row (D-126), or null when neither applies. */
  restockAction: (listed: ListedItem) => MenuAction | null;
}) {
  const readOnly = useReadOnlyText();
  const why = useId();
  const items = state.status === 'ready' ? state.value : [];
  return (
    <section aria-labelledby="dashboard-low" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionHeading id="dashboard-low" accent="low" icon={TrendingDown}>
          Low stock
        </SectionHeading>
        {items.length > 0 ? (
          <Link
            href={companyHref(companyId, 'items', { show: 'low' })}
            className="inline-flex min-h-11 items-center rounded-control px-2 font-semibold text-link hover:bg-surface-sunken"
          >
            {/* No number (D-121): the card counts in-stock low items, the list shows out ones too. */}
            See all <span className="sr-only">low-stock items</span>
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
              {readOnly('stock')}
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
                restock={restockAction(listed)}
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
  restock,
}: {
  companyId: CompanyId;
  listed: ListedItem;
  canWrite: boolean;
  why: string;
  onUpdate: (listed: ListedItem) => void;
  restock: MenuAction | null;
}) {
  const { item } = listed;
  const restockState = restockChip(item, Date.now());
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
          {/* In words, coloured to match the cards (D-118). */}
          {out ? (
            <StatusChip accent="out">Out</StatusChip>
          ) : (
            <StatusChip accent="low">Low</StatusChip>
          )}
          {restockState === null ? null : (
            <StatusChip accent={CHIP[restockState.kind].accent}>
              <Icon
                icon={CHIP[restockState.kind].icon}
                className="mr-1 size-3 flex-none"
                strokeWidth={2.4}
              />
              {restockState.text}
            </StatusChip>
          )}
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
        <PlusMinusIcon className="mr-1.5 h-3.5 w-7 flex-none" />
        Update <span className="sr-only">{item.name}</span>
      </button>
      {restock === null ? null : (
        <MenuButton label={`More actions for ${item.name}`} actions={[restock]} />
      )}
    </li>
  );
}
