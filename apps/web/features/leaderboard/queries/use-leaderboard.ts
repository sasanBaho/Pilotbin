'use client';

import { previousMonth, usageMonthKey, type CompanyId } from '@pilotbin/shared';
import { useCallback } from 'react';

import { useCardValue } from '../../dashboard/queries/use-card-value';
import { leaderboardApi } from './leaderboard-queries';

/**
 * The leaderboard's parts on Home (D-201), each loaded, retried and re-read with the page like
 * any dashboard card. Nothing is read until the company's time zone is known (the month is the
 * company's). `uid` is the signed-in person's; `isManager` picks the role's reads.
 */
export function useLeaderboard({
  companyId,
  timeZone,
  uid,
  isManager,
  nowMs,
}: {
  companyId: CompanyId;
  timeZone: string | null;
  uid: string | null;
  isManager: boolean;
  nowMs: number;
}) {
  const month = timeZone === null ? null : usageMonthKey(nowMs, timeZone);
  const lastMonth = month === null ? null : previousMonth(month);
  const ready = month !== null && lastMonth !== null && uid !== null;
  const board = useCardValue(
    useCallback(
      () =>
        leaderboardApi.loadBoard(
          companyId,
          month ?? '',
          lastMonth ?? '',
          isManager ? null : (uid ?? ''),
        ),
      [companyId, month, lastMonth, isManager, uid],
    ),
    ready,
  );
  const thanked = useCardValue(
    useCallback(
      () => leaderboardApi.monthThanked(companyId, lastMonth ?? ''),
      [companyId, lastMonth],
    ),
    ready && isManager,
  );
  const ownThanks = useCardValue(
    useCallback(
      () => leaderboardApi.ownThanks(companyId, uid ?? '', lastMonth ?? ''),
      [companyId, uid, lastMonth],
    ),
    ready && !isManager,
  );
  return { month, lastMonth, board, thanked, ownThanks };
}
