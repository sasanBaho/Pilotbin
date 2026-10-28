'use client';

import type { CompanyId } from '@pilotbin/shared';
import { ClipboardCheck, ListChecks } from 'lucide-react';

import { formatShortDate } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import type { OpenRequests } from '../queries/dashboard-queries';
import type { useCardValue } from '../queries/use-card-value';
import { SectionHeading } from './accents';
import { DashboardCard } from './dashboard-card';

/** "Next due Thu 29 Oct", or "Overdue · was due Tue 27 Oct": in words, not colour alone. */
export function soonestDueText(dueMs: number, nowMs: number, timeZone: string | null): string {
  const due = formatShortDate(dueMs, timeZone);
  return dueMs < nowMs ? `Overdue · was due ${due}` : `Next due ${due}`;
}

export const CHECKS_HEADING = 'Inventory check requests';

/** "1 Open request", "2 Items to confirm". */
const plural = (n: number, one: string, many: string) => ({
  number: String(n),
  words: n === 1 ? one : many,
});

/**
 * Inventory check requests (D-116; named so in D-118): items to confirm for every member (the banner's sums), and for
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
      <SectionHeading id="dashboard-checks" accent="confirm" icon={ClipboardCheck}>
        {CHECKS_HEADING}
      </SectionHeading>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li>
          <DashboardCard
            href={companyHref(companyId, 'toConfirm')}
            title="Items to confirm"
            state={toConfirm.state}
            text={(n: number) => plural(n, 'Item to confirm', 'Items to confirm')}
            accent="confirm"
            icon={ClipboardCheck}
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
              accent="requests"
              icon={ListChecks}
              onRetry={open.retry}
              announce={announce}
            />
          </li>
        ) : null}
      </ul>
    </section>
  );
}
