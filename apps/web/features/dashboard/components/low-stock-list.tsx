'use client';

import { formatQuantity, type CompanyId } from '@pilotbin/shared';
import { AlarmClock, ClipboardList, Truck } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';

import { Icon, PlusMinusIcon, type LucideIcon } from '../../../components/ui/icons';
import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';
import { restockChip } from '../../restock/restock-messages';
import { companyHref } from '../../../lib/routes/company-href';
import { useReadOnlyText } from '../../company/entitlement-context';
import type { ListedItem } from '../../items/queries/item-pages';
import { STOCK_MESSAGES } from '../../items/stock-adjust';
import type { CardState } from '../queries/use-card-value';
import { CARD_MESSAGES, RetryButton, SEE_ALL_CLASS, SectionTitle } from './dashboard-card';

export const LOW_LIST_HEADING = 'Running low';
export const LOW_LIST_MESSAGES = {
  empty: 'Nothing is low right now.',
  loading: 'Loading low-stock items…',
  readOnly: STOCK_MESSAGES.readOnly,
} as const;

/**
 * The restock chip (D-126; colours D-127): beside "Low" or "Out", the same size, with a
 * decorative icon (a clipboard, a truck, an alarm clock); the words say it.
 */
const CHIP: Record<'reported' | 'ordered' | 'overdue', { tone: string; icon: LucideIcon }> = {
  reported: { tone: 'bg-tint text-tint-fg', icon: ClipboardList },
  ordered: { tone: 'bg-success-bg text-success-fg', icon: Truck },
  overdue: { tone: 'bg-attention-tint text-attention-tint-fg', icon: AlarmClock },
};

/** "Out" at 0 or below, else "Low": a word, with its tint (never colour alone). */
export function StockChip({ out }: { out: boolean }) {
  return (
    <span
      data-chip=""
      className={`inline-flex flex-none items-center rounded-full px-2 text-xs leading-5 font-extrabold ${
        out ? 'bg-attention-tint text-attention-tint-fg' : 'bg-low-bg text-low-fg'
      }`}
    >
      {out ? 'Out' : 'Low'}
    </span>
  );
}

/**
 * Running low (FR-DASH-02, D-117): the 10 lowest active low items, lowest first. Each row opens
 * the item, with its name, a Low/Out chip, its quantity against its minimum and a bar of how far
 * below it is (decorative: the numbers say it); beside it "+ / − Update" (D-119) opens the Update
 * dialog for any member, off in a read-only company with why. "See all" opens Items → Low stock.
 * Restock (D-126): a chip says "Reported", "On order" or "Overdue" when one applies, and a "⋯"
 * beside Update has Report low stock, or Follow up while reported.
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
    <section aria-labelledby="dashboard-low" className="flex min-w-0 flex-col gap-3">
      <SectionTitle
        id="dashboard-low"
        end={
          items.length > 0 ? (
            <Link href={companyHref(companyId, 'items', { show: 'low' })} className={SEE_ALL_CLASS}>
              {/* No number (D-121): the count is in-stock low items, the list shows out ones too. */}
              See all <span className="sr-only">low-stock items</span>
            </Link>
          ) : null
        }
      >
        {LOW_LIST_HEADING}
      </SectionTitle>
      {state.status === 'loading' ? (
        <p className="text-fg-muted">{LOW_LIST_MESSAGES.loading}</p>
      ) : state.status === 'error' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-fg-muted">{CARD_MESSAGES.failed}</p>
          <RetryButton label={LOW_LIST_HEADING} onRetry={onRetry} />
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
            className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface py-1 shadow-sm"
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
  const amount = (n: number) => formatQuantity(n, item.precision);
  const out = item.quantity <= 0;
  const min = item.minQuantity;
  const pct =
    out || min === null || min <= 0
      ? 0
      : Math.max(5, Math.min(100, Math.round((item.quantity / min) * 100)));
  return (
    <li className="flex items-center gap-2 px-2 py-1.5 sm:gap-3">
      <Link
        href={companyHref(companyId, 'item', { item: listed.id })}
        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-1.5 rounded-control px-2 py-1.5 hover:bg-surface-sunken"
      >
        <span className="truncate font-bold text-fg">{item.name}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-fg-muted">
          <StockChip out={out} />
          {restockState === null ? null : (
            <span
              data-chip=""
              className={`inline-flex flex-none items-center rounded-full px-2 text-xs leading-5 font-extrabold ${CHIP[restockState.kind].tone}`}
            >
              <Icon
                icon={CHIP[restockState.kind].icon}
                className="mr-1 size-3 flex-none"
                strokeWidth={2.4}
              />
              {restockState.text}
            </span>
          )}
          <span className="tabular-nums">
            {min === null
              ? `${amount(item.quantity)} ${item.unit}`
              : `${amount(item.quantity)} of ${amount(min)} ${item.unit}`}
            <span className="sr-only">{min === null ? '' : ' minimum'}</span>
          </span>
        </span>
        {min === null ? null : (
          <span aria-hidden="true" className="block h-1.5 overflow-hidden rounded-full bg-tint">
            <span
              className={`block h-full rounded-full ${out ? 'bg-attention' : 'bg-low-border'}`}
              style={{ width: `${String(pct)}%` }}
            />
          </span>
        )}
      </Link>
      <button
        type="button"
        disabled={!canWrite}
        aria-describedby={canWrite ? undefined : why}
        onClick={() => {
          onUpdate(listed);
        }}
        className="inline-flex min-h-11 flex-none items-center rounded-full bg-surface-sunken px-3.5 text-sm font-bold text-fg hover:enabled:bg-tint hover:enabled:ring-1 hover:enabled:ring-border-strong disabled:cursor-not-allowed disabled:bg-disabled-bg disabled:text-disabled-fg"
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
