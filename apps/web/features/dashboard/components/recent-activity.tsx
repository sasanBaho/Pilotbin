'use client';

import { formatQuantity, type CompanyId, type StockMovementDoc } from '@pilotbin/shared';
import Link from 'next/link';

import { formatTime } from '../../../lib/format/dates';
import { groupByDay } from '../../../lib/format/day-groups';
import { companyHref } from '../../../lib/routes/company-href';
import { describeMovement } from '../../items/history/describe-movement';
import type { RecentMovement } from '../queries/dashboard-queries';
import type { CardState } from '../queries/use-card-value';
import { CARD_MESSAGES, RetryButton, SEE_ALL_CLASS, SectionTitle } from './dashboard-card';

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

/** "+2" green, "−3" tangerine, "0" grey (a count that matched). */
export function changeChip(m: StockMovementDoc): { text: string; className: string } {
  if (m.delta > 0) return { text: `+${qty(m.delta)}`, className: 'bg-success-bg text-success-fg' };
  if (m.delta < 0)
    return {
      text: `−${qty(-m.delta)}`,
      className: 'bg-attention-tint text-attention-tint-fg',
    };
  return { text: '0', className: 'bg-tint text-tint-fg' };
}

/** "Maya Ross" → "MR", "Sasan" → "S". */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts.slice(0, 1);
  return letters.map((p) => (p ?? '').charAt(0).toUpperCase()).join('');
}

/**
 * Recent activity (FR-DASH-03, D-117): the company's latest 10 stock changes, newest first, in
 * History's words (the same describer): who, what, then the item, from and to, and the time,
 * under a heading for each day (D-149). Names
 * are the ones each movement stores, never the member list. Each row opens the item. Managers
 * get "See all in Activity"; employees don't (Activity is managers only).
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
    <section aria-labelledby="dashboard-recent" className="flex min-w-0 flex-col gap-3">
      <SectionTitle
        id="dashboard-recent"
        end={
          isManager ? (
            <Link href={companyHref(companyId, 'activity')} className={SEE_ALL_CLASS}>
              {RECENT_MESSAGES.seeAll}
            </Link>
          ) : null
        }
      >
        Recent activity
      </SectionTitle>
      {state.status === 'loading' ? (
        <p className="text-fg-muted">{RECENT_MESSAGES.loading}</p>
      ) : state.status === 'error' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-fg-muted">{CARD_MESSAGES.failed}</p>
          <RetryButton label="Recent activity" onRetry={onRetry} />
        </div>
      ) : state.value.length === 0 ? (
        <p className="rounded-card border border-dashed border-border-strong bg-surface p-4 text-fg">
          {RECENT_MESSAGES.empty}
        </p>
      ) : (
        // Grouped by day, with the day above its rows, as on Activity (D-149).
        <div aria-label="Recent stock changes" role="group" className="flex flex-col gap-4">
          {groupByDay(
            state.value,
            (r) => r.movement.createdAt.toMillis(),
            timeZone,
            Date.now(),
          ).map((day) => (
            <div key={day.key} className="flex flex-col gap-2">
              <h3
                id={`recent-${day.key}`}
                className="px-1 text-xs font-extrabold tracking-[0.12em] text-fg-muted uppercase"
              >
                {day.label}
              </h3>
              <ul
                aria-labelledby={`recent-${day.key}`}
                className="flex flex-col divide-y divide-border rounded-card border border-border bg-surface py-1 shadow-sm"
              >
                {day.entries.map(({ id, movement }) => {
                  const { actor, text } = describeMovement(movement, { timeZone });
                  const chip = changeChip(movement);
                  return (
                    <li key={id} className="px-1.5 py-1">
                      <Link
                        href={companyHref(companyId, 'item', { item: movement.itemId })}
                        className="flex min-h-11 items-center gap-3 rounded-control px-2 py-1.5 hover:bg-surface-sunken"
                      >
                        <span
                          aria-hidden="true"
                          className="grid size-9 flex-none place-items-center rounded-full bg-tint text-xs font-extrabold text-tint-fg"
                        >
                          {initials(actor)}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="text-fg">
                            <strong className="font-bold">{actor}</strong> {text}
                          </span>
                          <span className="text-sm text-fg-muted">
                            {movement.itemName} · {fromTo(movement)} ·{' '}
                            {formatTime(movement.createdAt.toMillis(), timeZone)}
                          </span>
                        </span>
                        {/* It repeats the from and to beside it, so it is hidden from assistive tech. */}
                        <span
                          aria-hidden="true"
                          className={`flex-none rounded-full px-2.5 py-0.5 text-sm font-extrabold tabular-nums ${chip.className}`}
                        >
                          {chip.text}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
