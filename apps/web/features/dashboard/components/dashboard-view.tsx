'use client';

import type { CompanyId, ItemCountKind } from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Plus } from 'lucide-react';
import Link from 'next/link';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import {
  useCompanyEntitlement,
  useReadOnlyText,
  writesAllowed,
} from '../../company/entitlement-context';
import { canDo, EMPLOYEE_SWITCH_MESSAGES, switchesKnown } from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { useNotifications } from '../../notifications/notifications-context';
import { StockSavedNotice } from './stock-saved-notice';
import { AddItemButton } from '../../items/components/add-item-button';
import { UpdateStockDialog } from '../../items/components/stock-actions';
import type { ListedItem } from '../../items/queries/item-pages';
import { resultNotice } from '../../items/stock-adjust';
import { dashboardApi } from '../queries/dashboard-queries';
import { useCardValue } from '../queries/use-card-value';
import { RestockNoticeView, restockMenuAction, useRestockFlow } from '../../restock/restock-flow';
import { LowStockList } from './low-stock-list';
import { DASHBOARD_MESSAGES, OverviewCard } from './overview-card';
import { RecentActivity } from './recent-activity';
import { todoCount, TodoList } from './todo-list';

export { soonestDueText } from './todo-list';
export { DASHBOARD_MESSAGES, ITEM_CARDS } from './overview-card';

/** Changes that arrive this close together (one re-read) are said together, once. */
export const ANNOUNCE_GATHER_MS = 400;

/**
 * /c/dashboard/ (FR-DASH-01, D-116; laid out in D-126), every member, phone first. The overview
 * card (how many things need you, and the active, low-stock and out-of-stock counts, each a
 * `count()` and a link to that Items list) beside To do (out of stock, items to confirm, a
 * manager's open requests, low stock). Under them the 10 lowest low items with "+ / − Update"
 * (D-117, D-119) and recent activity. Each part loads, fails and retries on its own; all read
 * again when the page comes back into view. Restock (D-126): Running low's rows show their
 * restock state (Reported, On order, Overdue) and have Report low stock or Follow up beside
 * Update; no counts of their own.
 */
export function DashboardView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const { entitlement, refresh } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);
  const header = useCompanyHeader(companyId);
  // "Add items" (D-135), live: managers always; employees while it is on.
  const allowedToAdd = canDo(role, 'create_items', header.switches);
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
  const { timeZone } = header;
  const todo = { companyId, isManager, timeZone, out, low, toConfirm, open };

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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-5">
        <OverviewCard
          companyId={companyId}
          counts={{ active, low, out }}
          needsYou={todoCount(todo)}
          announce={announce}
        />
        <TodoList {...todo} announce={announce} />
      </div>

      <StockSavedNotice text={saved} />
      {restock.notice === null ? null : (
        <RestockNoticeView companyId={companyId} notice={restock.notice} />
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-5">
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
        <RecentActivity
          companyId={companyId}
          state={recent.state}
          onRetry={recent.retry}
          isManager={isManager}
          timeZone={timeZone}
        />
      </div>

      {restock.sheet}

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
                orderId:
                  updating.item.procurement.state === 'ordered'
                    ? updating.item.procurement.requestId
                    : undefined,
                // Not known yet (D-138): neither the question nor the note.
                canReceive: switchesKnown(role, header.switches)
                  ? canDo(role, 'receive_items', header.switches)
                  : null,
              }
        }
        onCancel={() => {
          setUpdating(null);
        }}
        onDone={({ result, delivery }) => {
          const item = updating?.item;
          setUpdating(null);
          if (item !== undefined) {
            setSaved(delivery?.text ?? resultNotice(result, item.precision, item.unit));
          }
          // What changed: the list, the counts and recent activity are read again.
          for (const part of [lowList, recent, active, low, out]) part.reload();
        }}
        onRefresh={() => dashboardApi.itemQuantity(companyId, updating?.id ?? '')}
        onEntitlementChange={refresh}
      />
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
