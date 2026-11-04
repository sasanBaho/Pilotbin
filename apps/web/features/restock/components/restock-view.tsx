'use client';

import { MARK_ORDERED_MAX, type CompanyId } from '@pilotbin/shared';
import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { PageHeader } from '../../../components/ui/page-header';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import {
  useCompanyEntitlement,
  useReadOnlyText,
  writesAllowed,
} from '../../company/entitlement-context';
import { canDo, EMPLOYEE_SWITCH_MESSAGES, switchesKnown } from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import type { CardState } from '../../dashboard/queries/use-card-value';
import { useNotifications } from '../../notifications/notifications-context';
import { useOrderFlow } from '../order-flow';
import { arrivalTargetOf, orderLineOf, receiveTargetOf } from '../order-targets';
import { readTab, RESTOCK_TABS, type RestockTab } from '../queries/restock-pages';
import { useRestockCounts, useRestockTab, type TabCounts } from '../queries/use-restock-tab';
import { ORDER_MESSAGES } from '../restock-messages';
import { ClosedRow, OnOrderRow, ReportedRow } from './restock-rows';

/**
 * /c/items/restock/ (D-125 §11, D-128), every member (transparency, D-026): three tabs as links
 * (`?tab=`), Reported (newest first), On order (soonest first, so overdue ones lead) and Closed
 * (newest first), 25 a page with Load more, and the counts on the first two. Managers select
 * reports to Mark as ordered (1–50; two or more make one order) or Don't order (one at a time);
 * every member receives deliveries; managers change arrival dates and cancel orders. Off, with
 * why, in a read-only or deactivated company.
 */
export function RestockView() {
  const { companyId, role } = useActiveCompany();
  const tab = readTab(useSearchParams().get('tab'));
  const { counts, reload } = useRestockCounts(companyId);
  // The bell's restock lines take these counts here (D-128): no reads of its own, and they follow
  // every action on this page.
  const report = useNotifications()?.reportRestock;
  useEffect(() => {
    report?.({ pending: cardOf(counts.pending), overdue: cardOf(counts.overdue) });
  }, [report, counts.pending, counts.overdue]);
  return (
    // As wide as Items, its parent page, so the two line up (owner, 2026-11-04; was max-w-3xl).
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <Link
        href={companyHref(companyId, 'items')}
        className="inline-flex min-h-11 items-center gap-1 self-start font-medium text-link underline underline-offset-2"
      >
        <Icon icon={ChevronLeft} />
        All items
      </Link>
      <PageHeader section="items" title={ORDER_MESSAGES.page} description={ORDER_MESSAGES.intro} />
      <RestockTabs companyId={companyId} tab={tab} counts={counts} />
      <TabList
        key={tab}
        companyId={companyId}
        tab={tab}
        isManager={role === 'manager'}
        onChanged={reload}
      />
    </main>
  );
}

/** A count as the bell takes it: unknown (null) while loading or after a failure. */
const cardOf = (n: number | null): CardState<number> =>
  n === null ? { status: 'loading' } : { status: 'ready', value: n };

/** The tabs, as links (each has its own address, so the bell can open one); counts on two. */
function RestockTabs({
  companyId,
  tab,
  counts,
}: {
  companyId: CompanyId;
  tab: RestockTab;
  counts: TabCounts;
}) {
  const count = (to: RestockTab): string | null => {
    if (to === 'reported') return counts.pending === null ? null : String(counts.pending);
    if (to === 'on-order' && counts.ordered !== null) {
      return counts.overdue === null || counts.overdue === 0
        ? String(counts.ordered)
        : `${String(counts.ordered)} · ${ORDER_MESSAGES.overdueCount(counts.overdue)}`;
    }
    return null;
  };
  return (
    <nav aria-label="Restock lists" className="flex flex-wrap gap-2">
      {RESTOCK_TABS.map((to) => {
        const n = count(to);
        return (
          <Link
            key={to}
            href={companyHref(companyId, 'restock', { tab: to })}
            aria-current={tab === to ? 'page' : undefined}
            className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-semibold ${
              tab === to
                ? 'border-primary bg-primary text-on-primary'
                : 'border-border-strong bg-surface text-fg hover:bg-surface-sunken'
            }`}
          >
            {ORDER_MESSAGES.tabs[to]}
            {n === null ? null : <span className="font-bold">{n}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

function TabList({
  companyId,
  tab,
  isManager,
  onChanged,
}: {
  companyId: CompanyId;
  tab: RestockTab;
  isManager: boolean;
  onChanged: () => void;
}) {
  const header = useCompanyHeader(companyId);
  const { entitlement, refresh } = useCompanyEntitlement();
  const readOnly = useReadOnlyText();
  const canWrite = writesAllowed(entitlement);
  const off = canWrite ? null : readOnly('restock');
  const { state, reload, loadMore } = useRestockTab(companyId, tab);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<readonly string[]>([]);
  // "Receive deliveries" (D-135), live: managers always; employees while it is on.
  const role = isManager ? 'manager' : 'employee';
  const canReceive = canDo(role, 'receive_items', header.switches);
  // The line saying a manager receives waits until it's known (D-138): no flash.
  const receiveOffKnown = switchesKnown(role, header.switches) && !canReceive;
  const orders = useOrderFlow({
    companyId,
    timeZone: header.timeZone,
    canReceive,
    onChanged: () => {
      setSelected([]);
      setSelecting(false);
      reload();
      onChanged();
    },
    onEntitlementChange: refresh,
  });

  const entries = state.status === 'ready' ? state.entries : [];
  const chosen = entries.filter((e) => selected.includes(e.id));
  const full = selected.length >= MARK_ORDERED_MAX;
  const toggle = (id: string) => {
    setSelected((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  };
  const selectMode = tab === 'reported' && isManager && selecting;

  return (
    <section aria-label={ORDER_MESSAGES.tabs[tab]} className="flex flex-col gap-4">
      {off === null ? null : <FormAlert tone="warning">{off}</FormAlert>}
      {tab === 'reported' && !isManager ? (
        <p className="text-fg-muted">{ORDER_MESSAGES.managersOrder}</p>
      ) : null}
      {tab === 'on-order' && receiveOffKnown && off === null ? (
        <p className="text-fg-muted">{EMPLOYEE_SWITCH_MESSAGES.managerReceives}</p>
      ) : null}
      {tab === 'reported' && isManager && !selecting && entries.length > 0 ? (
        <Button
          variant="secondary"
          className="sm:w-auto sm:self-start"
          disabled={!canWrite}
          onClick={() => {
            orders.clearNotice();
            setSelecting(true);
          }}
        >
          {ORDER_MESSAGES.select}
        </Button>
      ) : null}
      <div role="status" aria-live="polite" className="empty:hidden">
        {orders.notice === null ? null : (
          <FormAlert tone={orders.notice.tone}>{orders.notice.text}</FormAlert>
        )}
      </div>

      {state.status === 'loading' ? (
        <p role="status" className="text-fg-muted">
          Loading…
        </p>
      ) : null}
      {state.status === 'failed' ? (
        <div className="flex flex-col gap-3">
          <FormAlert tone="error">{ORDER_MESSAGES.listFailed}</FormAlert>
          <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={reload}>
            Try again
          </Button>
        </div>
      ) : null}
      {state.status === 'ready' && entries.length === 0 ? (
        <p className="text-fg-muted">{ORDER_MESSAGES.empty[tab]}</p>
      ) : null}

      {/* Select mode: stays in view at the top while the list scrolls (clear of the phone bar). */}
      {selectMode ? (
        <div
          role="region"
          aria-label="Selected reports"
          className="sticky top-0 z-10 rounded-card border border-border-strong bg-surface p-3 shadow-md"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <p role="status" className="font-semibold text-fg sm:mr-auto">
              {ORDER_MESSAGES.selected(selected.length)}
              {full ? (
                <span className="block text-sm font-normal text-fg-muted">
                  {ORDER_MESSAGES.selectMax(MARK_ORDERED_MAX)}
                </span>
              ) : null}
            </p>
            <div className="grid grid-cols-2 gap-2 sm:flex">
              <Button
                className="col-span-2 sm:w-auto"
                disabled={chosen.length === 0}
                onClick={() => {
                  orders.open.order({
                    lines: chosen.map((e) => orderLineOf(e.id, e.request)),
                  });
                }}
              >
                {ORDER_MESSAGES.markOrdered}
              </Button>
              <Button
                variant="secondary"
                className="sm:w-auto"
                disabled={chosen.length !== 1}
                onClick={() => {
                  const [only] = chosen;
                  if (only === undefined) return;
                  orders.open.reason({
                    kind: 'dont-order',
                    purchaseRequestId: only.id,
                    name: only.request.itemName,
                  });
                }}
              >
                {ORDER_MESSAGES.dontOrder}
              </Button>
              <Button
                variant="secondary"
                className="sm:w-auto"
                onClick={() => {
                  setSelecting(false);
                  setSelected([]);
                }}
              >
                {ORDER_MESSAGES.doneSelecting}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
      {entries.length > 0 ? (
        <ul aria-label={ORDER_MESSAGES.tabs[tab]} className="flex flex-col gap-3">
          {entries.map((entry) =>
            tab === 'reported' ? (
              <ReportedRow
                key={entry.id}
                companyId={companyId}
                entry={entry}
                timeZone={header.timeZone}
                select={
                  selectMode
                    ? {
                        checked: selected.includes(entry.id),
                        disabled: full,
                        onToggle: () => {
                          toggle(entry.id);
                        },
                      }
                    : null
                }
              />
            ) : tab === 'on-order' ? (
              <OnOrderRow
                key={entry.id}
                companyId={companyId}
                entry={entry}
                timeZone={header.timeZone}
                isManager={isManager}
                readOnly={off}
                canReceive={canReceive}
                onReceive={() => {
                  orders.open.receive(receiveTargetOf(entry.id, entry.request));
                }}
                onArrival={() => {
                  orders.open.arrival(arrivalTargetOf(entry.id, entry.request));
                }}
                onCancel={() => {
                  orders.open.reason({
                    kind: 'cancel-order',
                    purchaseRequestId: entry.id,
                    name: entry.request.itemName,
                  });
                }}
              />
            ) : (
              <ClosedRow
                key={entry.id}
                companyId={companyId}
                entry={entry}
                timeZone={header.timeZone}
              />
            ),
          )}
        </ul>
      ) : null}

      {state.status === 'ready' && state.cursor !== null ? (
        <Button
          variant="secondary"
          className="sm:w-auto sm:self-center"
          busy={state.more === 'loading'}
          onClick={loadMore}
        >
          {ORDER_MESSAGES.loadMore}
        </Button>
      ) : null}
      {state.status === 'ready' && state.more === 'failed' ? (
        <FormAlert tone="error">{ORDER_MESSAGES.moreFailed}</FormAlert>
      ) : null}

      {orders.sheets}
    </section>
  );
}
