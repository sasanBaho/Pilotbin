'use client';

import { type CompanyId, type UsagePeriod } from '@pilotbin/shared';
import { getAggregateFromServer } from 'firebase/firestore';
import { useCallback, useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { USAGE_PERIODS, USAGE_SUMS, usagePeriods, usageQuery } from './usage-query';

/**
 * One period's sums. `countedLower` and `countedHigher` are the parts of Used and Received that
 * came from answers to confirm requests (D-109): already inside them, never added to them.
 */
export interface UsageTotals {
  used: number;
  received: number;
  countedLower: number;
  countedHigher: number;
}

export type UsageState =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; totals: Record<UsagePeriod, UsageTotals> };

/**
 * An item's usage for this month, last month and this year (D-101): three sum aggregations (each
 * with all four sums, so the counted parts cost no extra query, D-109), run
 * when the page opens and again when `refresh` changes (a stock change on the page). Each costs
 * one read per 1,000 movements it covers, at least one.
 */
export function useItemUsage(
  companyId: CompanyId,
  itemId: string,
  timeZone: string,
  refresh: unknown,
): { usage: UsageState; reload: () => void } {
  const [usage, setUsage] = useState<UsageState>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    const run = { live: true };
    setUsage({ state: 'loading' });
    const periods = usagePeriods(Date.now(), timeZone);
    void (async () => {
      try {
        const results = await Promise.all(
          USAGE_PERIODS.map((period) =>
            getAggregateFromServer(
              usageQuery(getDb(), companyId, itemId, periods[period]),
              USAGE_SUMS,
            ),
          ),
        );
        if (!run.live) return;
        const totals = Object.fromEntries(
          USAGE_PERIODS.map((period, i) => {
            const data = results[i]?.data();
            return [
              period,
              {
                used: data?.used ?? 0,
                received: data?.received ?? 0,
                countedLower: data?.countedLower ?? 0,
                countedHigher: data?.countedHigher ?? 0,
              },
            ];
          }),
        ) as Record<UsagePeriod, UsageTotals>;
        setUsage({ state: 'ready', totals });
      } catch {
        if (run.live) setUsage({ state: 'error' });
      }
    })();
    return () => {
      run.live = false;
    };
  }, [companyId, itemId, timeZone, refresh, attempt]);

  return { usage, reload };
}
