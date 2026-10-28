'use client';

import { formatQuantity, type CompanyId, type StockMovementDoc } from '@pilotbin/shared';
import { History } from 'lucide-react';
import Link from 'next/link';

import { formatDateTime } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import { describeMovement } from '../../items/history/describe-movement';
import type { RecentMovement } from '../queries/dashboard-queries';
import type { CardState } from '../queries/use-card-value';
import { SectionHeading, StatusChip, type Accent } from './accents';
import { CARD_MESSAGES } from './dashboard-card';

export const RECENT_MESSAGES = {
  empty: 'No stock changes yet.',
  loading: 'Loading recent activity…',
  seeAll: 'See all in Activity',
} as const;

const qty = (n: number) => formatQuantity(n, 3);

/** Where the stock went: "14 → 11 box", or "Started at 12 box" for a new item. */
export function fromTo(m: StockMovementDoc): string {
  if (m.source.type === 'initial') return `Started at ${qty(m.newQuantity)} ${m.unit}`;
  return `${qty(m.previousQuantity)} → ${qty(m.newQuantity)} ${m.unit}`;
}

/**
 * The change as a chip (D-118): "+2" green, "−3" amber, "0" blue (a count that matched). It
 * repeats the from and to beside it, so it is hidden from assistive technology.
 */
export function changeChip(m: StockMovementDoc): { text: string; accent: Accent } {
  if (m.delta > 0) return { text: `+${qty(m.delta)}`, accent: 'active' };
  if (m.delta < 0) return { text: `−${qty(-m.delta)}`, accent: 'low' };
  return { text: '0', accent: 'confirm' };
}

/**
 * Recent activity (FR-DASH-03, D-117): the company's latest 10 stock changes, newest first, in
 * History's words (the same describer, so corrections and confirm answers read alike): who, what,
 * then the item, from and to, and when. Names are the ones each movement stores, never the
 * member list (employees can't read it). Each row opens the item. Managers get "See all in
 * Activity"; employees don't (Activity is managers only).
 */
export function RecentActivity({
  companyId,
  state,
  onRetry,
  isManager,
  timeZone,
}: {
  companyId: CompanyId;
  state: CardState<RecentMovement[]>;
  onRetry: () => void;
  isManager: boolean;
  timeZone: string | null;
}) {
  return (
    <section aria-labelledby="dashboard-recent" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionHeading id="dashboard-recent" accent="requests" icon={History}>
          Recent activity
        </SectionHeading>
        {isManager ? (
          <Link
            href={companyHref(companyId, 'activity')}
            className="inline-flex min-h-11 items-center rounded-control px-2 font-semibold text-link hover:bg-surface-sunken"
          >
            {RECENT_MESSAGES.seeAll}
          </Link>
        ) : null}
      </div>
      {state.status === 'loading' ? (
        <p className="text-fg-muted">{RECENT_MESSAGES.loading}</p>
      ) : state.status === 'error' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-fg-muted">{CARD_MESSAGES.failed}</p>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-11 rounded-control border border-border-strong bg-surface px-3 text-sm font-semibold text-fg hover:bg-surface-sunken"
          >
            {CARD_MESSAGES.retry} <span className="sr-only">(Recent activity)</span>
          </button>
        </div>
      ) : state.value.length === 0 ? (
        <p className="rounded-card border border-dashed border-border-strong bg-surface p-4 text-fg">
          {RECENT_MESSAGES.empty}
        </p>
      ) : (
        <ul
          aria-label="Recent stock changes"
          className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface"
        >
          {state.value.map(({ id, movement }) => {
            const { actor, text } = describeMovement(movement, { timeZone });
            const chip = changeChip(movement);
            return (
              <li key={id} className="p-1.5">
                <Link
                  href={companyHref(companyId, 'item', { item: movement.itemId })}
                  className="flex min-h-11 items-center gap-3 rounded-control px-2 py-1.5 hover:bg-surface-sunken"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-fg">
                      <strong className="font-semibold">{actor}</strong> {text}
                    </span>
                    <span className="text-sm text-fg-muted">
                      {movement.itemName} · {fromTo(movement)} ·{' '}
                      {formatDateTime(movement.createdAt.toMillis(), timeZone)}
                    </span>
                  </span>
                  <span aria-hidden="true" className="flex-none tabular-nums">
                    <StatusChip accent={chip.accent}>{chip.text}</StatusChip>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
