'use client';

import type { CompanyId, FollowUpSettings, ItemDoc } from '@pilotbin/shared';
import { useId, useRef, useState } from 'react';

import { ClipboardList } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icons';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import { useOrderFlow } from '../order-flow';
import { arrivalTargetOf, orderLineOf, receiveTargetOf } from '../order-targets';
import { useOpenReport } from '../queries/use-open-report';
import { useOrderSize } from '../queries/use-order-size';
import {
  ORDER_MESSAGES,
  restockBadge,
  restockErrorText,
  RESTOCK_MESSAGES,
} from '../restock-messages';
import { reportTargetOf } from '../restock-flow';
import type { Received } from './receive-sheet';
import { ReportSheet, type ReportTarget } from './report-sheet';
import { RestockBadgeView } from './restock-badge';
import { Ordered, Reported } from './restock-card-states';

/**
 * The item page's restock card (D-126, D-128), under the stock card, for every member:
 * - nothing open: Report low stock (any active item, low or not; FR-LOW-02); managers may also
 *   Mark as ordered an item nobody reported (D-125, question 18);
 * - reported: the report, Follow up, Withdraw report; for managers Mark as ordered, Don't order;
 * - ordered or overdue: the order; Receive delivery for every member; for managers Change
 *   arrival date and Cancel order.
 * One read, only when the item points to a report (and one for an order group's size). Off, with
 * why, in a read-only company.
 */
export function RestockCard({
  companyId,
  itemId,
  item,
  uid,
  isManager,
  canWrite,
  canReceive,
  readOnlyText,
  timeZone,
  followUp,
  onChanged,
  onReceived,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  itemId: string;
  item: ItemDoc;
  uid: string;
  isManager: boolean;
  canWrite: boolean;
  /** This member may receive deliveries (D-135), live; null while not known yet (D-138). */
  canReceive: boolean | null;
  readOnlyText: string;
  timeZone: string | null;
  followUp: FollowUpSettings | null;
  /** The item changed (reported, ordered, received, closed): read it again. */
  onChanged: () => void;
  /** A delivery, or an Add stock in its place: the quantity now, without a read. */
  onReceived?: (received: Received) => void;
  onEntitlementChange: () => void;
}) {
  const why = useId();
  const { report, reload } = useOpenReport(companyId, item.procurement.requestId);
  const orderSize = useOrderSize(
    companyId,
    report.state === 'ready' ? (report.request.orderId ?? null) : null,
  );
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'error'; text: string } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const orders = useOrderFlow({
    companyId,
    timeZone,
    canReceive: canReceive === true,
    onChanged: () => {
      onChanged();
      reload();
    },
    onReceived: (_, received) => onReceived?.(received),
    onEntitlementChange,
  });
  const badge = restockBadge(item, Date.now());

  if (item.status !== 'active' && item.procurement.state === 'none') return null;

  async function run(action: () => Promise<unknown>, done: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    orders.clearNotice();
    try {
      await action();
      setNotice({ tone: 'success', text: done });
      onChanged();
      reload();
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setNotice({ tone: 'error', text: restockErrorText(error, item.name, timeZone) });
      reload();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const off = canWrite ? undefined : why;
  const shown = notice ?? orders.notice;
  return (
    // D-129: the heading above a white card, as on Home.
    <section id="restock" aria-labelledby={`${why}-title`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`${why}-title`} className="mr-auto text-lg font-extrabold tracking-tight text-fg">
          {RESTOCK_MESSAGES.cardTitle}
        </h2>
        {badge === null ? null : <RestockBadgeView badge={badge} />}
      </div>
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-sm">
        {item.procurement.state === 'none' ? (
          <>
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className="grid size-11 flex-none place-items-center rounded-tile bg-tint text-tint-fg"
              >
                <Icon icon={ClipboardList} className="size-6" strokeWidth={2.2} />
              </span>
              <p className="min-w-0 flex-1 text-fg-muted">{RESTOCK_MESSAGES.none}</p>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button
                className="min-h-11 py-2 sm:w-auto"
                disabled={!canWrite}
                aria-describedby={off}
                onClick={() => {
                  setNotice(null);
                  orders.clearNotice();
                  setTarget(reportTargetOf({ id: itemId, item }));
                }}
              >
                {RESTOCK_MESSAGES.report}
              </Button>
              {isManager ? (
                <Button
                  variant="secondary"
                  className="min-h-11 py-2 sm:w-auto"
                  disabled={!canWrite}
                  aria-describedby={off}
                  onClick={() => {
                    setNotice(null);
                    orders.open.order({
                      lines: [
                        {
                          purchaseRequestId: null,
                          itemId,
                          name: item.name,
                          unit: item.unit,
                          precision: item.precision,
                          // Nothing to prefill from (D-136, D-137): it starts empty.
                          suggested: null,
                          supplierId: item.supplierId ?? null,
                        },
                      ],
                    });
                  }}
                >
                  {ORDER_MESSAGES.markOrdered}
                </Button>
              ) : null}
            </div>
          </>
        ) : report.state === 'loading' || report.state === 'none' ? (
          <p role="status" className="text-fg-muted">
            Loading…
          </p>
        ) : report.state === 'error' ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-fg-muted">{RESTOCK_MESSAGES.loadFailed}</p>
            <Button variant="secondary" className="sm:w-auto" onClick={reload}>
              {RESTOCK_MESSAGES.retry}
            </Button>
          </div>
        ) : report.request.status === 'pending' ? (
          <Reported
            request={report.request}
            timeZone={timeZone}
            followUp={followUp}
            canWrite={canWrite}
            off={off}
            busy={busy}
            mayWithdraw={isManager || report.request.requestedBy === uid}
            isManager={isManager}
            onFollowUp={() =>
              void run(
                () => restockApi.sendFollowUp(companyId, newRequestId(), report.id),
                RESTOCK_MESSAGES.followedUp,
              )
            }
            onWithdraw={() => {
              setConfirm({
                title: RESTOCK_MESSAGES.withdrawTitle,
                body: RESTOCK_MESSAGES.withdrawBody,
                confirmLabel: 'Withdraw',
                busyLabel: 'Withdrawing…',
                run: () =>
                  run(
                    () => restockApi.withdrawReport(companyId, newRequestId(), report.id),
                    RESTOCK_MESSAGES.withdrawn,
                  ),
              });
            }}
            onOrder={() => {
              setNotice(null);
              orders.open.order({
                lines: [
                  {
                    ...orderLineOf(report.id, report.request),
                    supplierId: item.supplierId ?? null,
                  },
                ],
              });
            }}
            onDontOrder={() => {
              setNotice(null);
              orders.open.reason({
                kind: 'dont-order',
                purchaseRequestId: report.id,
                name: item.name,
              });
            }}
          />
        ) : (
          <Ordered
            request={report.request}
            orderSize={orderSize}
            timeZone={timeZone}
            isManager={isManager}
            canWrite={canWrite}
            canReceive={canReceive}
            off={off}
            onReceive={() => {
              setNotice(null);
              orders.open.receive(receiveTargetOf(report.id, report.request));
            }}
            onArrival={() => {
              setNotice(null);
              orders.open.arrival(arrivalTargetOf(report.id, report.request));
            }}
            onCancel={() => {
              setNotice(null);
              orders.open.reason({
                kind: 'cancel-order',
                purchaseRequestId: report.id,
                name: item.name,
              });
            }}
          />
        )}

        {!canWrite && item.status === 'active' ? (
          <p id={why} className="text-sm text-fg-muted">
            {readOnlyText}
          </p>
        ) : null}
        {shown === null ? null : <FormAlert tone={shown.tone}>{shown.text}</FormAlert>}
      </div>

      <ReportSheet
        companyId={companyId}
        target={target}
        timeZone={timeZone}
        onClose={() => {
          setTarget(null);
        }}
        onDone={(done, outcome) => {
          setTarget(null);
          setNotice(
            outcome.kind === 'reported'
              ? { tone: 'success', text: RESTOCK_MESSAGES.reported(done.name) }
              : { tone: 'info', text: RESTOCK_MESSAGES.alreadyReported(done.name) },
          );
          onChanged();
        }}
        onEntitlementChange={onEntitlementChange}
      />
      {orders.sheets}
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </section>
  );
}
