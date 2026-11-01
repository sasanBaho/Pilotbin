'use client';

import {
  formatQuantity,
  isOverdue,
  type CompanyId,
  type PurchaseRequestDoc,
} from '@pilotbin/shared';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';
import { formatDateTime } from '../../../lib/format/dates';
import { companyHref } from '../../../lib/routes/company-href';
import type { ListedRequest } from '../queries/restock-pages';
import { dayLabel, ORDER_MESSAGES, RESTOCK_MESSAGES, type RestockBadge } from '../restock-messages';
import { RestockBadgeView } from './restock-badge';

const amountOf = (n: number, r: PurchaseRequestDoc) =>
  `${formatQuantity(n, r.precision)} ${r.unit}`;

/** An order's badge, from the request: "Ordered · Thu 5 Nov", "Overdue · was due Thu 5 Nov". */
export function orderBadge(request: PurchaseRequestDoc, nowMs: number): RestockBadge | null {
  if (request.expectedArrivalDate === undefined) return null;
  const day = dayLabel(request.expectedArrivalDate);
  return isOverdue(request.overdueFrom?.toMillis(), nowMs)
    ? { kind: 'overdue', text: `Overdue · was due ${day}` }
    : { kind: 'ordered', text: `Ordered · ${day}` };
}

/** "6 of 10 box received", or "Received so far: 6 box"; nothing before the first delivery. */
export function receivedLine(request: PurchaseRequestDoc): string | null {
  if (request.receivedQuantity <= 0) return null;
  return request.orderedQuantity === undefined
    ? RESTOCK_MESSAGES.receivedSoFar(amountOf(request.receivedQuantity, request))
    : ORDER_MESSAGES.receivedOf(
        formatQuantity(request.receivedQuantity, request.precision),
        amountOf(request.orderedQuantity, request),
      );
}

/** The item's name, a link to its page's restock card. */
function ItemLink({ companyId, request }: { companyId: CompanyId; request: PurchaseRequestDoc }) {
  return (
    <Link
      href={`${companyHref(companyId, 'item', { item: request.itemId })}#restock`}
      className="font-bold [overflow-wrap:anywhere] text-fg underline-offset-2 hover:underline"
    >
      {request.itemName}
    </Link>
  );
}

const rowClass = 'flex flex-col gap-2 rounded-card border border-border bg-surface p-4';

/**
 * A pending report: the item, who reported it and when, how many they asked for, the note and
 * the follow-ups. In a manager's select mode, a checkbox named for the item.
 */
export function ReportedRow({
  companyId,
  entry,
  timeZone,
  select,
}: {
  companyId: CompanyId;
  entry: ListedRequest;
  timeZone: string | null;
  select: { checked: boolean; disabled: boolean; onToggle: () => void } | null;
}) {
  const r = entry.request;
  return (
    <li className={`${rowClass} ${select?.checked === true ? 'border-2 border-primary' : ''}`}>
      <div className="flex items-start gap-3">
        {select === null ? null : (
          <input
            type="checkbox"
            aria-label={`Select ${r.itemName}`}
            checked={select.checked}
            disabled={select.disabled && !select.checked}
            className="mt-0.5 size-6 flex-none accent-primary"
            onChange={select.onToggle}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <ItemLink companyId={companyId} request={r} />
          <p className="text-sm text-fg-muted">
            {RESTOCK_MESSAGES.reportedBy(
              r.requestedByName,
              formatDateTime(r.createdAt.toMillis(), timeZone),
            )}
          </p>
          {r.suggestedQuantity === undefined ? null : (
            <p className="text-fg">{RESTOCK_MESSAGES.wanted(amountOf(r.suggestedQuantity, r))}</p>
          )}
          {/* Plain text, as written (D-086). */}
          {r.note === undefined ? null : (
            <p className="rounded-control bg-surface-sunken px-3 py-2 break-words text-fg">
              {r.note}
            </p>
          )}
          {r.followUpCount === 0 || r.lastFollowUpAt === undefined ? null : (
            <p className="text-sm text-fg-muted">
              {RESTOCK_MESSAGES.followUps(
                r.followUpCount,
                formatDateTime(r.lastFollowUpAt.toMillis(), timeZone),
              )}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}

/**
 * An order: the item, Ordered or Overdue with its date, the supplier, what has arrived, who
 * ordered it; Receive delivery for managers, and for employees while "Receive deliveries" is on
 * (D-135; the tab says who does it otherwise), and for managers a "⋯" with Change arrival date
 * and Cancel order. Off, with why, in a read-only company.
 */
export function OnOrderRow({
  companyId,
  entry,
  timeZone,
  isManager,
  readOnly,
  canReceive = true,
  onReceive,
  onArrival,
  onCancel,
}: {
  companyId: CompanyId;
  entry: ListedRequest;
  timeZone: string | null;
  isManager: boolean;
  /** Why the actions are off, or null when they are on. */
  readOnly: string | null;
  /** This member may receive deliveries (D-135). */
  canReceive?: boolean;
  onReceive: () => void;
  onArrival: () => void;
  onCancel: () => void;
}) {
  const r = entry.request;
  const badge = orderBadge(r, Date.now());
  const received = receivedLine(r);
  const more: MenuAction[] =
    readOnly === null
      ? [
          { label: ORDER_MESSAGES.changeArrival, onSelect: onArrival },
          { label: ORDER_MESSAGES.cancelOrder, onSelect: onCancel, tone: 'danger' },
        ]
      : [
          { label: ORDER_MESSAGES.changeArrival, disabledReason: readOnly },
          { label: ORDER_MESSAGES.cancelOrder, disabledReason: readOnly },
        ];
  return (
    <li className={rowClass}>
      <div className="flex flex-wrap items-center gap-2">
        <ItemLink companyId={companyId} request={r} />
        {badge === null ? null : <RestockBadgeView badge={badge} />}
      </div>
      <Lines>
        {r.expectedArrivalTime === undefined ? null : (
          <p>{ORDER_MESSAGES.arrivesAt(r.expectedArrivalTime)}</p>
        )}
        {r.supplierName === undefined ? null : <p>{RESTOCK_MESSAGES.supplier(r.supplierName)}</p>}
        {r.orderedQuantity === undefined ? null : (
          <p>{RESTOCK_MESSAGES.orderedAmount(amountOf(r.orderedQuantity, r))}</p>
        )}
        {received === null ? null : <p>{received}</p>}
        {r.orderedAt === undefined ? null : (
          <p className="text-sm text-fg-muted">
            {RESTOCK_MESSAGES.orderedBy(
              r.orderedByName ?? '',
              formatDateTime(r.orderedAt.toMillis(), timeZone),
            )}
          </p>
        )}
      </Lines>
      <div className="flex items-center gap-2">
        {/* Read-only shows it off with why (D-135 §6.1); a switch that's off hides it. */}
        {canReceive || readOnly !== null ? (
          <Button
            variant="secondary"
            className="sm:w-auto"
            disabled={readOnly !== null}
            aria-label={`${ORDER_MESSAGES.receive}: ${r.itemName}`}
            onClick={onReceive}
          >
            {ORDER_MESSAGES.receive}
          </Button>
        ) : null}
        {isManager ? <MenuButton label={`More actions for ${r.itemName}`} actions={more} /> : null}
      </div>
    </li>
  );
}

/** A closed report or order: how and when it closed, and by whom. Notes aren't shown here. */
export function ClosedRow({
  companyId,
  entry,
  timeZone,
}: {
  companyId: CompanyId;
  entry: ListedRequest;
  timeZone: string | null;
}) {
  const r = entry.request;
  const when = r.closedAt === undefined ? '' : formatDateTime(r.closedAt.toMillis(), timeZone);
  const how = r.closeReason === undefined ? '' : ORDER_MESSAGES.closedLine[r.closeReason](when);
  const received = r.receivedQuantity > 0 ? amountOf(r.receivedQuantity, r) : null;
  return (
    <li className={rowClass}>
      <ItemLink companyId={companyId} request={r} />
      <Lines>
        <p>
          {how} {ORDER_MESSAGES.by(r.closedByName ?? '')}
        </p>
        {received === null || r.closeReason === 'received' ? null : (
          <p>{RESTOCK_MESSAGES.receivedSoFar(received)}</p>
        )}
        {received !== null && r.closeReason === 'received' ? (
          <p>{`${ORDER_MESSAGES.received}: ${received}`}</p>
        ) : null}
      </Lines>
    </li>
  );
}

function Lines({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-1 text-fg">{children}</div>;
}
