'use client';

import {
  followUpAvailability,
  formatQuantity,
  type CompanyId,
  type FollowUpSettings,
  type ItemDoc,
  type PurchaseRequestDoc,
} from '@pilotbin/shared';
import { useId, useRef, useState } from 'react';

import { ClipboardList } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icons';
import { FormAlert } from '../../../components/ui/form-alert';
import { formatDateTime } from '../../../lib/format/dates';
import { newRequestId } from '../../../lib/ids';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import { useOpenReport } from '../queries/use-open-report';
import {
  arrivalLabel,
  followUpBlock,
  restockBadge,
  restockErrorText,
  RESTOCK_MESSAGES,
} from '../restock-messages';
import { reportTargetOf } from '../restock-flow';
import { ReportSheet, type ReportTarget } from './report-sheet';
import { RestockBadgeView } from './restock-badge';

/**
 * The item page's restock card (D-126), under the stock card, for every member:
 * - nothing open: Report low stock (any active item, low or not; FR-LOW-02);
 * - reported: who and when, how many they asked for, the note; Follow up for any member, off with
 *   "You can follow up from …" while too soon; Withdraw report for the reporter or a manager;
 * - ordered or overdue: the date, the supplier and quantities, read-only for now (receiving and
 *   the managers' order actions come with slice 4).
 * One read, only when the item points to a report. Off, with why, in a read-only company.
 */
export function RestockCard({
  companyId,
  itemId,
  item,
  uid,
  isManager,
  canWrite,
  readOnlyText,
  timeZone,
  followUp,
  onChanged,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  itemId: string;
  item: ItemDoc;
  uid: string;
  isManager: boolean;
  canWrite: boolean;
  readOnlyText: string;
  timeZone: string | null;
  followUp: FollowUpSettings | null;
  /** The item changed (reported, withdrawn): read it again. */
  onChanged: () => void;
  onEntitlementChange: () => void;
}) {
  const why = useId();
  const { report, reload } = useOpenReport(companyId, item.procurement.requestId);
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'info' | 'error'; text: string } | null>(
    null,
  );
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const badge = restockBadge(item, Date.now());

  if (item.status !== 'active' && item.procurement.state === 'none') return null;

  async function run(action: () => Promise<unknown>, done: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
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
  return (
    // D-128: the heading above a white card, as on Home.
    <section id="restock" aria-labelledby={`${why}-title`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`${why}-title`} className="mr-auto text-lg font-extrabold tracking-tight text-fg">
          {RESTOCK_MESSAGES.cardTitle}
        </h2>
        {badge === null ? null : <RestockBadgeView badge={badge} />}
      </div>
      <div className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4 shadow-sm">
        {item.procurement.state === 'none' ? (
          <div className="flex flex-wrap items-center gap-3">
            <span
              aria-hidden="true"
              className="grid size-11 flex-none place-items-center rounded-tile bg-tint text-tint-fg"
            >
              <Icon icon={ClipboardList} className="size-6" strokeWidth={2.2} />
            </span>
            <p className="min-w-0 flex-1 basis-48 text-fg-muted">{RESTOCK_MESSAGES.none}</p>
            <Button
              className="min-h-11 py-2 sm:w-auto"
              disabled={!canWrite}
              aria-describedby={off}
              onClick={() => {
                setNotice(null);
                setTarget(reportTargetOf({ id: itemId, item }));
              }}
            >
              {RESTOCK_MESSAGES.report}
            </Button>
          </div>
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
          />
        ) : (
          <Ordered request={report.request} timeZone={timeZone} />
        )}

        {!canWrite && item.status === 'active' ? (
          <p id={why} className="text-sm text-fg-muted">
            {readOnlyText}
          </p>
        ) : null}
        {notice === null ? null : <FormAlert tone={notice.tone}>{notice.text}</FormAlert>}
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
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </section>
  );
}

function Reported({
  request,
  timeZone,
  followUp,
  canWrite,
  off,
  busy,
  mayWithdraw,
  onFollowUp,
  onWithdraw,
}: {
  request: PurchaseRequestDoc;
  timeZone: string | null;
  followUp: FollowUpSettings | null;
  canWrite: boolean;
  off: string | undefined;
  busy: boolean;
  mayWithdraw: boolean;
  onFollowUp: () => void;
  onWithdraw: () => void;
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
        {used ? null : (
          <Button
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
      </div>
      {blocked === null ? null : (
        <p id={hint} className="text-sm text-fg-muted">
          {blocked}
        </p>
      )}
    </div>
  );
}

function Ordered({ request, timeZone }: { request: PurchaseRequestDoc; timeZone: string | null }) {
  const amount = (n: number) => `${formatQuantity(n, request.precision)} ${request.unit}`;
  const date =
    request.expectedArrivalDate === undefined
      ? ''
      : arrivalLabel(request.expectedArrivalDate, request.expectedArrivalTime);
  const overdue = (request.overdueFrom?.toMillis() ?? Infinity) <= Date.now();
  return (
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
        </p>
      )}
      <p className="text-sm text-fg-muted">{RESTOCK_MESSAGES.ordersLater}</p>
    </div>
  );
}
