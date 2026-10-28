'use client';

import type { CompanyId } from '@pilotbin/shared';

import { formatShortDate } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import type { OpenRequests } from '../queries/dashboard-queries';
import type { useCardValue } from '../queries/use-card-value';
import { DashboardCard } from './dashboard-card';

/** "Next due Thu 29 Oct", or "Overdue · was due Tue 27 Oct": in words, not colour alone. */
export function soonestDueText(dueMs: number, nowMs: number, timeZone: string | null): string {
  const due = formatShortDate(dueMs, timeZone);
  return dueMs < nowMs ? `Overdue · was due ${due}` : `Next due ${due}`;
}

/** "1 Open request", "2 Items to confirm". */
const plural = (n: number, one: string, many: string) => ({
  number: String(n),
  words: n === 1 ? one : many,
});

/**
 * Inventory checks (D-116): items to confirm for every member (the banner's sums), and for
 * managers the open requests with the soonest due date.
 */
export function InventoryChecks({
  companyId,
  isManager,
  timeZone,
  toConfirm,
  open,
  announce,
}: {
  companyId: CompanyId;
  isManager: boolean;
  timeZone: string | null;
  toConfirm: ReturnType<typeof useCardValue<number>>;
  open: ReturnType<typeof useCardValue<OpenRequests>>;
  announce: (message: string) => void;
}) {
  return (
    <section aria-labelledby="dashboard-checks" className="flex flex-col gap-3">
      <h2 id="dashboard-checks" className="text-lg font-bold text-fg">
        Inventory checks
      </h2>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li>
          <DashboardCard
            href={companyHref(companyId, 'toConfirm')}
            title="Items to confirm"
            state={toConfirm.state}
            text={(n: number) => plural(n, 'Item to confirm', 'Items to confirm')}
            tone={(n) => (n > 0 ? 'attention' : 'plain')}
            onRetry={toConfirm.retry}
            announce={announce}
          />
        </li>
        {isManager ? (
          <li>
            <DashboardCard
              href={companyHref(companyId, 'activity', { view: 'requests' })}
              title="Open requests"
              state={open.state}
              text={(r: OpenRequests) => ({
                ...plural(r.count, 'Open request', 'Open requests'),
                ...(r.soonestDueMs === null
                  ? {}
                  : { detail: soonestDueText(r.soonestDueMs, Date.now(), timeZone) }),
              })}
              tone={() => 'plain'}
              onRetry={open.retry}
              announce={announce}
            />
          </li>
        ) : null}
      </ul>
    </section>
  );
}
