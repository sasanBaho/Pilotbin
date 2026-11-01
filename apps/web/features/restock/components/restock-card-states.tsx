'use client';

import {
  followUpAvailability,
  formatQuantity,
  type FollowUpSettings,
  type PurchaseRequestDoc,
} from '@pilotbin/shared';
import { useId } from 'react';

import { Button } from '../../../components/ui/button';
import { formatDateTime } from '../../../lib/format/dates';
import { EMPLOYEE_SWITCH_MESSAGES } from '../../company/employee-access';
import { arrivalLabel, followUpBlock, ORDER_MESSAGES, RESTOCK_MESSAGES } from '../restock-messages';

/**
 * Reported: who and when, how many they asked for, the note; Follow up for any member, off with
 * "You can follow up from …" while too soon; Withdraw report for the reporter or a manager; and
 * for managers Mark as ordered and Don't order (D-128).
 */
export function Reported({
  request,
  timeZone,
  followUp,
  canWrite,
  off,
  busy,
  mayWithdraw,
  isManager,
  onFollowUp,
  onWithdraw,
  onOrder,
  onDontOrder,
}: {
  request: PurchaseRequestDoc;
  timeZone: string | null;
  followUp: FollowUpSettings | null;
  canWrite: boolean;
  off: string | undefined;
  busy: boolean;
  mayWithdraw: boolean;
  isManager: boolean;
  onFollowUp: () => void;
  onWithdraw: () => void;
  onOrder: () => void;
  onDontOrder: () => void;
}) {
  const hint = useId();
  const amount = (n: number) => `${formatQuantity(n, request.precision)} ${request.unit}`;
  const availability =
    followUp === null
      ? null
      : followUpAvailability(
          {
            status: request.status,
            createdAtMs: request.createdAt.toMillis(),
            followUpCount: request.followUpCount,
            lastFollowUpAtMs: request.lastFollowUpAt?.toMillis() ?? null,
          },
          followUp,
          Date.now(),
        );
  const blocked = availability === null ? null : followUpBlock(availability, timeZone);
  const used = availability !== null && !availability.ok && availability.reason === 'limit_reached';
  const off2 = [off, blocked === null ? undefined : hint].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-3">
      <dl className="flex flex-col gap-1 text-fg">
        <dt className="sr-only">Reported</dt>
        <dd>
          {RESTOCK_MESSAGES.reportedBy(
            request.requestedByName,
            formatDateTime(request.createdAt.toMillis(), timeZone),
          )}
        </dd>
        {request.suggestedQuantity === undefined ? null : (
          <>
            <dt className="sr-only">Amount</dt>
            <dd>{RESTOCK_MESSAGES.wanted(amount(request.suggestedQuantity))}</dd>
          </>
        )}
        {request.note === undefined ? null : (
          <>
            <dt className="sr-only">Note</dt>
            {/* Plain text, as written (D-086). */}
            <dd className="rounded-control bg-surface-sunken px-3 py-2 break-words">
              {request.note}
            </dd>
          </>
        )}
        {request.followUpCount === 0 || request.lastFollowUpAt === undefined ? null : (
          <>
            <dt className="sr-only">Follow-ups</dt>
            <dd className="text-sm text-fg-muted">
              {RESTOCK_MESSAGES.followUps(
                request.followUpCount,
                formatDateTime(request.lastFollowUpAt.toMillis(), timeZone),
              )}
            </dd>
          </>
        )}
      </dl>
      {used ? (
        <p className="text-sm text-fg-muted">
          {RESTOCK_MESSAGES.followUpsUsed(request.followUpCount)}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {isManager ? (
          <Button
            className="sm:w-auto"
            disabled={!canWrite || busy}
            aria-describedby={off}
            onClick={onOrder}
          >
            {ORDER_MESSAGES.markOrdered}
          </Button>
        ) : null}
        {used ? null : (
          <Button
            variant={isManager ? 'secondary' : 'primary'}
            className="sm:w-auto"
            disabled={!canWrite || blocked !== null || busy}
            aria-describedby={off2}
            onClick={onFollowUp}
          >
            {RESTOCK_MESSAGES.followUp}
          </Button>
        )}
        {mayWithdraw ? (
          <Button
            variant="secondary"
            className="sm:w-auto"
            disabled={!canWrite || busy}
            aria-describedby={off}
            onClick={onWithdraw}
          >
            {RESTOCK_MESSAGES.withdraw}
          </Button>
        ) : null}
        {isManager ? (
          <Button
            variant="secondary"
            className="sm:w-auto"
            disabled={!canWrite || busy}
            aria-describedby={off}
            onClick={onDontOrder}
          >
            {ORDER_MESSAGES.dontOrder}
          </Button>
        ) : null}
      </div>
      {blocked === null ? null : (
        <p id={hint} className="text-sm text-fg-muted">
          {blocked}
        </p>
      )}
    </div>
  );
}

/**
 * Ordered or overdue: the date ("Was due …" once overdue, from `overdueFrom`), the supplier, the
 * quantities and who ordered it; Receive delivery for managers, and for employees while "Receive
 * deliveries" is on (D-135; otherwise a line says a manager does it); Change arrival date and
 * Cancel order for managers. Off, with why, in a read-only company.
 */
export function Ordered({
  request,
  orderSize,
  timeZone,
  isManager,
  canWrite,
  canReceive,
  off,
  onReceive,
  onArrival,
  onCancel,
}: {
  request: PurchaseRequestDoc;
  /** Items ordered together with this one, when it was part of an order group. */
  orderSize: number | null;
  timeZone: string | null;
  isManager: boolean;
  canWrite: boolean;
  /** This member may receive deliveries (D-135); null while not known yet (D-138). */
  canReceive: boolean | null;
  off: string | undefined;
  onReceive: () => void;
  onArrival: () => void;
  onCancel: () => void;
}) {
  const amount = (n: number) => `${formatQuantity(n, request.precision)} ${request.unit}`;
  const date =
    request.expectedArrivalDate === undefined ? '' : arrivalLabel(request.expectedArrivalDate);
  const overdue = (request.overdueFrom?.toMillis() ?? Infinity) <= Date.now();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1 text-fg">
        <p className="font-semibold">
          {overdue ? RESTOCK_MESSAGES.wasDue(date) : RESTOCK_MESSAGES.arrives(date)}
        </p>
        {request.supplierName === undefined ? null : (
          <p>{RESTOCK_MESSAGES.supplier(request.supplierName)}</p>
        )}
        {request.orderedQuantity === undefined ? null : (
          <p>{RESTOCK_MESSAGES.orderedAmount(amount(request.orderedQuantity))}</p>
        )}
        {request.receivedQuantity > 0 ? (
          <p>{RESTOCK_MESSAGES.receivedSoFar(amount(request.receivedQuantity))}</p>
        ) : null}
        {request.orderedAt === undefined ? null : (
          <p className="text-sm text-fg-muted">
            {RESTOCK_MESSAGES.orderedBy(
              request.orderedByName ?? '',
              formatDateTime(request.orderedAt.toMillis(), timeZone),
            )}
            {orderSize === null || orderSize < 2
              ? null
              : ` · ${ORDER_MESSAGES.orderedWith(orderSize - 1)}`}
          </p>
        )}
      </div>
      {/* Read-only shows it off with why (D-135 §6.1); a switch that's off hides it. */}
      {canReceive === false && canWrite ? (
        <p className="text-fg-muted">{EMPLOYEE_SWITCH_MESSAGES.managerReceives}</p>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {canReceive === true || !canWrite ? (
          <Button
            className="sm:w-auto"
            disabled={!canWrite}
            aria-describedby={off}
            onClick={onReceive}
          >
            {ORDER_MESSAGES.receive}
          </Button>
        ) : null}
        {isManager ? (
          <>
            <Button
              variant="secondary"
              className="sm:w-auto"
              disabled={!canWrite}
              aria-describedby={off}
              onClick={onArrival}
            >
              {ORDER_MESSAGES.changeArrival}
            </Button>
            <Button
              variant="secondary"
              className="sm:w-auto"
              disabled={!canWrite}
              aria-describedby={off}
              onClick={onCancel}
            >
              {ORDER_MESSAGES.cancelOrder}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}
