'use client';

import type { CompanyId, ItemCountKind } from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { PageHeader } from '../../../components/ui/page-header';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import {
  useCompanyEntitlement,
  useReadOnlyText,
  writesAllowed,
} from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { useNotifications } from '../../notifications/notifications-context';
import { StockSavedNotice } from './stock-saved-notice';
import { AddItemButton } from '../../items/components/add-item-button';
import { UpdateStockDialog } from '../../items/components/stock-actions';
import type { ListedItem } from '../../items/queries/item-pages';
import { resultNotice } from '../../items/stock-adjust';
import { dashboardApi } from '../queries/dashboard-queries';
import { useCardValue } from '../queries/use-card-value';
import { InventoryChecks } from './inventory-checks';
import { LowStockList } from './low-stock-list';
import { RestockNoticeView, restockMenuAction, useRestockFlow } from '../../restock/restock-flow';
import { RecentActivity } from './recent-activity';
import { StockCards } from './stock-cards';

export { soonestDueText } from './inventory-checks';
export { ITEM_CARDS } from './stock-cards';

export { DASHBOARD_MESSAGES } from './stock-cards';

/** Changes that arrive this close together (one re-read) are said together, once. */
export const ANNOUNCE_GATHER_MS = 400;

/**
 * /c/dashboard/ (FR-DASH-01, D-116), every member. Stock: active, low-stock and out-of-stock
 * items, each a `count()` and a link to that Items list. Inventory check requests (D-118): items to confirm (the
 * banner's two sums, every member) and, for managers, the open requests with the soonest due
 * date. Under the stock cards, the 10 lowest low items with "+ / − Update" (D-117, D-119); last, recent
 * activity. Each part loads, fails and retries on its own; all read again when the page comes
 * back into view. Restock (D-126): the low-stock list's rows show their restock state (Reported,
 * On order, Overdue) and have Report low stock or Follow up beside Update; no counts of their own.
 */
export function DashboardView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const { timeZone } = useCompanyHeader(companyId);
  const { entitlement, refresh } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);
  const [updating, setUpdating] = useState<ListedItem | null>(null);
  const [saved, setSaved] = useState('');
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
  // In the shell, items to confirm is the bell's count, read once for the page (D-118); alone,
  // the page reads its own.
  const shared = useNotifications();
  const ownToConfirm = useCardValue(
    useCallback(() => dashboardApi.itemsToConfirm(companyId, uid ?? ''), [companyId, uid]),
    uid !== null && shared === null,
  );
  const toConfirm = shared?.toConfirm ?? ownToConfirm;
  const open = useCardValue(
    useCallback(() => dashboardApi.openRequests(companyId), [companyId]),
    isManager,
  );
  // The bell's open-requests number on Home: this list's, so no count() of its own.
  const report = shared?.reportOpenRequests;
  useEffect(() => {
    if (report === undefined || !isManager) return;
    const { state } = open;
    report(state.status === 'ready' ? { status: 'ready', value: state.value.count } : state);
  }, [report, isManager, open.state]);
  const lowList = useCardValue(
    useCallback(() => dashboardApi.lowStockList(companyId), [companyId]),
    true,
  );
  const recent = useCardValue(
    useCallback(() => dashboardApi.recentActivity(companyId), [companyId]),
    true,
  );
  const empty = active.state.status === 'ready' && active.state.value === 0 && canWrite;

  const readOnly = useReadOnlyText();
  const restock = useRestockFlow({
    companyId,
    timeZone,
    onChanged: () => {
      lowList.reload();
    },
    onEntitlementChange: refresh,
  });

  return (
    // pb-24: room on phones for the round Add item button (as on Items).
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 pb-24 lg:pb-0">
      <div className="flex items-start justify-between gap-4">
        <PageHeader section="home" title="Dashboard" />
        {/* The Items page's own button, same rules (D-119). */}
        <AddItemButton companyId={companyId} canAdd={canWrite} />
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <StockCards
        companyId={companyId}
        counts={{ active, low, out }}
        empty={empty}
        announce={announce}
      />

      <StockSavedNotice text={saved} />
      {restock.notice === null ? null : (
        <RestockNoticeView companyId={companyId} notice={restock.notice} />
      )}
      <LowStockList
        companyId={companyId}
        state={lowList.state}
        onRetry={lowList.retry}
        canWrite={canWrite}
        onUpdate={(listed) => {
          setSaved('');
          restock.clearNotice();
          setUpdating(listed);
        }}
        restockAction={(listed) =>
          restockMenuAction({
            listed,
            canWrite,
            readOnly,
            onReport: () => {
              setSaved('');
              restock.report(listed);
            },
            onFollowUp: () => {
              setSaved('');
              void restock.followUp(listed);
            },
          })
        }
      />
      {restock.sheet}

      <InventoryChecks
        companyId={companyId}
        isManager={isManager}
        timeZone={timeZone}
        toConfirm={toConfirm}
        open={open}
        announce={announce}
      />

      <RecentActivity
        companyId={companyId}
        state={recent.state}
        onRetry={recent.retry}
        isManager={isManager}
        timeZone={timeZone}
      />

      <UpdateStockDialog
        companyId={companyId}
        item={
          updating === null
            ? null
            : {
                id: updating.id,
                name: updating.item.name,
                unit: updating.item.unit,
                precision: updating.item.precision,
                quantity: updating.item.quantity,
              }
        }
        onCancel={() => {
          setUpdating(null);
        }}
        onDone={({ result }) => {
          const item = updating?.item;
          setUpdating(null);
          if (item !== undefined) setSaved(resultNotice(result, item.precision, item.unit));
          // What changed: the list, the counts and recent activity are read again.
          for (const part of [lowList, recent, active, low, out]) part.reload();
        }}
        onRefresh={() => dashboardApi.itemQuantity(companyId, updating?.id ?? '')}
        onEntitlementChange={refresh}
      />
    </main>
  );
}

function useItemCount(companyId: CompanyId, kind: ItemCountKind) {
  return useCardValue(
    useCallback(() => dashboardApi.countItems(companyId, kind), [companyId, kind]),
    true,
  );
}
