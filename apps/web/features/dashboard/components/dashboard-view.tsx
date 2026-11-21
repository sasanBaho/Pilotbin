'use client';

import type { CompanyId, ItemCountKind } from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Plus } from 'lucide-react';
import Link from 'next/link';

import { Icon } from '../../../components/ui/icons';
import { useAuth } from '../../auth/auth-provider';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { canDo, EMPLOYEE_SWITCH_MESSAGES, switchesKnown } from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { AddItemButton } from '../../items/components/add-item-button';
import { LeaderThanksCard } from '../../leaderboard/components/leader-thanks-card';
import { LeaderboardCard } from '../../leaderboard/components/leaderboard-card';
import { ThanksReceivedCard } from '../../leaderboard/components/thanks-received-card';
import { useLeaderboard } from '../../leaderboard/queries/use-leaderboard';
import { dashboardApi } from '../queries/dashboard-queries';
import { useCardValue } from '../queries/use-card-value';
import { CostCards } from './cost-cards';
import { DASHBOARD_MESSAGES, OverviewCard } from './overview-card';
import { RecentActivity } from './recent-activity';

export { DASHBOARD_MESSAGES, ITEM_CARDS } from './overview-card';

/** Changes that arrive this close together (one re-read) are said together, once. */
export const ANNOUNCE_GATHER_MS = 400;

/**
 * /c/dashboard/ (FR-DASH-01, D-116; laid out in D-195), every member, phone first. The stock box
 * (the active, low-stock and out-of-stock counts, each a `count()` and a link to that Items list)
 * and, for managers, Material costs and Top items by cost (D-195); Recent activity beside them.
 * Each part loads, fails and retries on its own; all read again when the page comes back into
 * view. D-195 took out To do and Running low: what they offered stays on Items, Restock and the
 * bell. D-201 added the monthly leaderboard (every member), last month's leader for a manager to
 * thank, and the leader's thank-you on their own Home.
 */
export function DashboardView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const { entitlement } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);
  const header = useCompanyHeader(companyId);
  // "Add items" (D-135), live: managers always; employees while it is on.
  const allowedToAdd = canDo(role, 'create_items', header.switches);
  // One "now" for the page: the chart's months and the default month don't move under it.
  const [nowMs] = useState(() => Date.now());
  const [announcement, setAnnouncement] = useState('');
  const gathered = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const announce = useCallback((message: string) => {
    gathered.current.push(message);
    if (timer.current !== null) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      setAnnouncement(`${gathered.current.join('. ')}.`);
      gathered.current = [];
    }, ANNOUNCE_GATHER_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const active = useItemCount(companyId, 'active');
  const low = useItemCount(companyId, 'low');
  const out = useItemCount(companyId, 'out');
  const recent = useCardValue(
    useCallback(() => dashboardApi.recentActivity(companyId), [companyId]),
    true,
  );
  const empty = active.state.status === 'ready' && active.state.value === 0 && canWrite;
  const { timeZone, currency } = header;
  const auth = useAuth();
  const leaderboard = useLeaderboard({
    companyId,
    timeZone,
    uid: auth.status === 'signed_in' ? auth.user.uid : null,
    isManager,
    nowMs,
  });
  const board = leaderboard.board.state;
  const lastLeader = board.status === 'ready' ? board.value.lastLeader : null;
  const thanked = leaderboard.thanked.state;
  const ownThanks = leaderboard.ownThanks.state;

  return (
    // pb-24: room on phones for the round Add item button (as on Items).
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 pb-24 lg:gap-8 lg:pb-0">
      <div className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm text-fg-muted">{todayText(timeZone)}</p>
          <h1 className="text-[28px] leading-tight font-extrabold tracking-tight text-fg sm:text-3xl">
            Dashboard
          </h1>
        </div>
        {/* The Items page's own button, same rules (D-119). */}
        <AddItemButton companyId={companyId} canAdd={canWrite} allowed={allowedToAdd} />
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {empty ? (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-dashed border-border-strong bg-surface p-4">
          <p className="text-fg">{DASHBOARD_MESSAGES.noItems}</p>
          {allowedToAdd ? (
            <Link
              href={companyHref(companyId, 'newItem')}
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-attention px-4 font-bold text-on-attention hover:bg-attention-hover"
            >
              <Icon icon={Plus} strokeWidth={2.4} />
              Add item
            </Link>
          ) : switchesKnown(role, header.switches) ? (
            // Only once the switches are known (D-138): never a flash while they load.
            <p className="text-fg-muted">{EMPLOYEE_SWITCH_MESSAGES.askToAdd}</p>
          ) : null}
        </div>
      ) : null}

      {/* D-201: last month's leader for a manager to thank, from the 1st until thanked. */}
      {isManager &&
      canWrite &&
      lastLeader !== null &&
      leaderboard.lastMonth !== null &&
      thanked.status === 'ready' &&
      !thanked.value ? (
        <LeaderThanksCard companyId={companyId} month={leaderboard.lastMonth} leader={lastLeader} />
      ) : null}
      {!isManager && ownThanks.status === 'ready' && ownThanks.value !== null ? (
        <ThanksReceivedCard companyId={companyId} thanks={ownThanks.value} />
      ) : null}

      {/* D-195: two columns from lg, both from the same top edge; one column on a phone, in
          the order stock, Material costs, Top items, Recent activity. */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start lg:gap-5">
        <div className="flex min-w-0 flex-col gap-6 lg:gap-5">
          <OverviewCard companyId={companyId} counts={{ active, low, out }} announce={announce} />
          {isManager && timeZone !== null && currency !== undefined ? (
            <CostCards
              companyId={companyId}
              currency={currency}
              timeZone={timeZone}
              nowMs={nowMs}
            />
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6 lg:gap-5">
          {leaderboard.month === null ? null : (
            <LeaderboardCard
              month={leaderboard.month}
              state={board}
              onRetry={leaderboard.board.retry}
              myUid={isManager || auth.status !== 'signed_in' ? null : auth.user.uid}
            />
          )}
          <RecentActivity
            companyId={companyId}
            state={recent.state}
            onRetry={recent.retry}
            isManager={isManager}
            timeZone={timeZone}
          />
        </div>
      </div>
    </main>
  );
}

/** "Thursday, 29 October", in the company's time zone. */
function todayText(timeZone: string | null): string {
  return new Intl.DateTimeFormat('en-CA', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(timeZone === null ? {} : { timeZone }),
  }).format(new Date());
}

function useItemCount(companyId: CompanyId, kind: ItemCountKind) {
  return useCardValue(
    useCallback(() => dashboardApi.countItems(companyId, kind), [companyId, kind]),
    true,
  );
}
