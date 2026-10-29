import { createHash } from 'node:crypto';

import {
  companyDocSchema,
  FOLLOW_UP_REFUSALS,
  fitsPrecision,
  followUpAvailability,
  historyEntryId,
  itemDocSchema,
  nextRequestStatus,
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
  restockEventId,
  systemClock,
  transitionRefusal,
  type cancelPurchaseRequestInputSchema,
  type Clock,
  type CloseReason,
  type ClosePurchaseRequestResult,
  type EventType,
  type HistoryType,
  type ItemDoc,
  type Precision,
  type PurchaseRequestDoc,
  type RateLimitName,
  type rejectPurchaseRequestInputSchema,
  type ReportLowStockResult,
  type reportLowStockInputSchema,
  type SendFollowUpResult,
  type sendFollowUpInputSchema,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import type { z } from 'zod';

import { writeAudit } from '../../../core/audit';
import { db } from '../../../core/admin';
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../../../core/rate-limit';
import { CONTENDED_MAX_ATTEMPTS } from '../../../core/transactions';
import { createEvent } from '../../items/repo/event-repo';
import { companyRef, itemRef } from '../../items/repo/item-repo';
import { entryByOp, historyEntryRef, purchaseRequestRef } from '../repo/restock-repo';

/**
 * Restock, slice 1 (Phase 6, D-125): report low stock, follow up, withdraw, Don't order, and the
 * hook archiving calls. Every call is one transaction that reads before it writes; a request
 * write adds exactly one history entry, numbered by the request's new `version`. On the item,
 * only `procurement` is written: never `updatedAt` or `version` (D-125, as D-109), so a report
 * never conflicts with an open edit form or reorders "Recently updated". Notes stay on the
 * request: never in history, audit entries, events or logs.
 */

type ReportInput = z.output<typeof reportLowStockInputSchema>;
type FollowUpInput = z.output<typeof sendFollowUpInputSchema>;
type CancelInput = z.output<typeof cancelPurchaseRequestInputSchema>;
type RejectInput = z.output<typeof rejectPurchaseRequestInputSchema>;

export interface RestockDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: RestockDeps = { clock: systemClock, writeAudit };
export const NO_REQUEST = { state: 'none' } as const;

export const nameOf = (context: CompanyContext) => (context.displayName ?? '').slice(0, 80);

/** The request a report creates: derived from the submission, so a retry finds it (D-073). */
export function purchaseRequestIdFor(context: CompanyContext, requestId: string): string {
  return deriveRequestDocId(context, 'purchase_request', requestId);
}

/** Marks the history entry a call writes, so a retry of the same submission finds it. */
export function opIdFor(context: CompanyContext, operation: string, requestId: string): string {
  return deriveRequestDocId(context, `restock_${operation}`, requestId);
}

/** Lower case, as the event schema requires (request IDs are mixed case). */
export function dedupeKey(prefix: string, id: string): string {
  return `${prefix}_${createHash('sha256').update(id).digest('hex').slice(0, 40)}`;
}

export async function reverify(tx: Transaction, context: CompanyContext, deps: RestockDeps) {
  await reverifyInTransaction(tx, context);
  await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);
}

function parseRequest(data: unknown): PurchaseRequestDoc {
  const parsed = purchaseRequestDocSchema.safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'purchase_request_unreadable');
  return parsed.data;
}

function parseItem(data: unknown): ItemDoc {
  const parsed = itemDocSchema.safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'item_unreadable');
  return parsed.data;
}

export async function readRequest(tx: Transaction, context: CompanyContext, id: string) {
  const snapshot = await tx.get(purchaseRequestRef(context, id));
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  return parseRequest(snapshot.data());
}

export async function readItem(tx: Transaction, context: CompanyContext, id: string) {
  const snapshot = await tx.get(itemRef(context, id));
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  return parseItem(snapshot.data());
}

/** The entry an earlier attempt of this call wrote, if any (a retry with the same requestId). */
export async function earlierEntry(
  tx: Transaction,
  context: CompanyContext,
  id: string,
  opId: string,
) {
  const found = await tx.get(entryByOp(context, id, opId));
  const [first] = found.docs;
  if (first === undefined) return null;
  const parsed = purchaseRequestHistoryDocSchema.safeParse(first.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'history_unreadable');
  return parsed.data;
}

/**
 * Counts one call against its per-user hourly limit (D-125): its last reads, then the counter's
 * write, so a refused call counts nothing. Fails closed (INTERNAL) until the project's config has
 * the key (seed-config --set rateLimits).
 */
export async function countCall(
  tx: Transaction,
  context: CompanyContext,
  limit: RateLimitName,
  nowMs: number,
): Promise<void> {
  const max = (await readRateLimitsInTransaction(tx))[limit];
  if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
  consumeCounter(tx, await readCounter(tx, limit, context.uid, nowMs), max);
}

/** The open request the item points to, read before the caller's writes; null if none is open. */
export interface OpenRestock {
  purchaseRequestId: string;
  request: PurchaseRequestDoc;
}

/** The warning for a pointer to a request that isn't open: a fixed message, nothing that names. */
export const STALE_RESTOCK_WARNING = 'Restock pointer was not open; item procurement cleared';

/**
 * The item's open request. The item's `procurement.requestId` is the one-open-request guard
 * (D-125): every request transaction reads and writes the item, so two reports for one item
 * conflict on it and the loser re-runs and sees the first. A pointer to a request that is
 * missing, unreadable or closed (which nothing should leave) never blocks anything: it counts as
 * none, the caller replaces it, and it is logged as one count-only warning.
 */
export async function readOpenRestock(
  tx: Transaction,
  context: CompanyContext,
  item: ItemDoc,
): Promise<OpenRestock | null> {
  const id = item.procurement.requestId;
  if (id === undefined) return null;
  const snapshot = await tx.get(purchaseRequestRef(context, id));
  const parsed = snapshot.exists ? purchaseRequestDocSchema.safeParse(snapshot.data()) : null;
  const open =
    parsed?.success === true &&
    (parsed.data.status === 'pending' || parsed.data.status === 'ordered');
  if (!open) {
    logger.warn(STALE_RESTOCK_WARNING, { staleRestockPointers: 1 });
    return null;
  }
  return { purchaseRequestId: id, request: parsed.data };
}

interface Close {
  purchaseRequestId: string;
  request: PurchaseRequestDoc;
  reason: Exclude<CloseReason, 'received'>;
  opId: string;
  now: Timestamp;
  decisionNote?: string | undefined;
}

const HISTORY_TYPE: Record<Close['reason'], HistoryType> = {
  rejected: 'rejected',
  withdrawn: 'withdrawn',
  cancelled: 'cancelled',
  item_archived: 'item_archived',
};

/**
 * Closes a pending report (withdraw, Don't order, or archiving its item): the request, its
 * history entry and its event. The caller writes the item's `procurement` and the audit entry.
 */
export function writeClose(tx: Transaction, context: CompanyContext, close: Close): void {
  const { purchaseRequestId: rid, request, reason, now } = close;
  const status = reason === 'rejected' ? 'rejected' : 'cancelled';
  const version = request.version + 1;
  const patch = {
    status,
    closedAt: now,
    closedBy: context.uid,
    closedByName: nameOf(context),
    closeReason: reason,
    ...(close.decisionNote === undefined ? {} : { decisionNote: close.decisionNote }),
    updatedAt: now,
    version,
  };
  purchaseRequestDocSchema.parse({ ...request, ...patch });
  tx.update(purchaseRequestRef(context, rid), patch);
  const type = HISTORY_TYPE[reason];
  tx.create(
    historyEntryRef(context, rid, historyEntryId(version, type)),
    purchaseRequestHistoryDocSchema.parse({
      type,
      actorUid: context.uid,
      actorName: nameOf(context),
      at: now,
      opId: close.opId,
      fromStatus: request.status,
      toStatus: status,
    }),
  );
  const eventType: EventType = status === 'rejected' ? 'request.rejected' : 'request.cancelled';
  const eventId =
    status === 'rejected' ? restockEventId.rejected(rid) : restockEventId.cancelled(rid);
  createEvent(tx, context, eventId, {
    type: eventType,
    dedupeKey: dedupeKey(status === 'rejected' ? 'request_rejected' : 'request_cancelled', rid),
    payload: {
      purchaseRequestId: rid,
      itemId: request.itemId,
      itemName: request.itemName,
      closeReason: reason,
      requestedBy: request.requestedBy,
    },
    createdAt: now,
    processing: 'pending',
  });
}

// reportLowStock ----------------------------------------------------------------------------------

/**
 * reportLowStock (FR-LOW-02): any active member (`report_low_stock`), class `write`. One
 * transaction: the retry check (the request's ID is derived from the submission), the item
 * (active, with no open request: else REQUEST_ALREADY_OPEN naming it), the quantity's decimals,
 * the per-user limit; then the request, its first history entry, the item's `procurement` (only
 * that field), one audit entry (never the note) and the `request.created` event.
 */
export async function reportLowStock(
  context: CompanyContext,
  input: ReportInput,
  deps: RestockDeps = defaultDeps,
): Promise<ReportLowStockResult> {
  const id = purchaseRequestIdFor(context, input.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);
      const earlier = await tx.get(purchaseRequestRef(context, id));
      if (earlier.exists) {
        // The same submission for another item is a client fault, not a retry.
        if (parseRequest(earlier.data()).itemId !== input.itemId) {
          throw new AppError('INVALID_INPUT');
        }
        return { purchaseRequestId: id, created: false };
      }
      const item = await readItem(tx, context, input.itemId);
      if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
      const open = await readOpenRestock(tx, context, item);
      if (open !== null) {
        throw new AppError('REQUEST_ALREADY_OPEN', undefined, {
          purchaseRequestId: open.purchaseRequestId,
        });
      }
      if (
        input.suggestedQuantity !== undefined &&
        !fitsPrecision(input.suggestedQuantity, item.precision as Precision)
      ) {
        throw new AppError('INVALID_INPUT');
      }
      const nowDate = deps.clock.now();
      await countCall(tx, context, 'reportLowStockPerHourPerUser', nowDate.getTime());

      const now = Timestamp.fromDate(nowDate);
      const request = purchaseRequestDocSchema.parse({
        itemId: input.itemId,
        itemName: item.name,
        unit: item.unit,
        precision: item.precision,
        status: 'pending',
        requestedBy: context.uid,
        requestedByName: nameOf(context),
        createdAt: now,
        ...(input.suggestedQuantity === undefined
          ? {}
          : { suggestedQuantity: input.suggestedQuantity }),
        ...(input.note === undefined ? {} : { note: input.note }),
        followUpCount: 0,
        arrivalChangeCount: 0,
        receivedQuantity: 0,
        receiptCount: 0,
        updatedAt: now,
        version: 1,
      });
      tx.create(purchaseRequestRef(context, id), request);
      tx.create(
        historyEntryRef(context, id, historyEntryId(1, 'reported')),
        purchaseRequestHistoryDocSchema.parse({
          type: 'reported',
          actorUid: context.uid,
          actorName: nameOf(context),
          at: now,
          opId: opIdFor(context, 'report', input.requestId),
          toStatus: 'pending',
          ...(input.suggestedQuantity === undefined ? {} : { quantity: input.suggestedQuantity }),
        }),
      );
      // Only procurement: never updatedAt or version (D-125).
      tx.update(itemRef(context, input.itemId), {
        procurement: { state: 'reported', requestId: id, reportedAt: now },
      });
      deps.writeAudit(tx, context, {
        action: 'purchase_request.reported',
        summary: 'Reported low stock',
        targetType: 'purchase_request',
        targetId: id,
        metadata: {
          itemId: input.itemId,
          itemName: item.name,
          ...(input.suggestedQuantity === undefined
            ? {}
            : { suggestedQuantity: input.suggestedQuantity, unit: item.unit }),
        },
        requestId: input.requestId,
      });
      createEvent(tx, context, restockEventId.created(id), {
        type: 'request.created',
        dedupeKey: dedupeKey('request_created', id),
        payload: {
          purchaseRequestId: id,
          itemId: input.itemId,
          itemName: item.name,
          requestedBy: context.uid,
        },
        createdAt: now,
        processing: 'pending',
      });
      return { purchaseRequestId: id, created: true };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

// sendFollowUp ------------------------------------------------------------------------------------

/**
 * sendFollowUp (FR-LOW-03 as amended by D-125): any active member, class `write`. The limits are
 * the company's `settings.followUp`, read in the transaction, and shared by the report: the first
 * after `minDaysBeforeFirst` from the report, each later one after `minDaysBetween` from the last
 * by anyone, at most `maxPerRequest`. Writes the request, a history entry and an audit entry that
 * name who, and the `request.follow_up` event. The item isn't written.
 */
export async function sendFollowUp(
  context: CompanyContext,
  input: FollowUpInput,
  deps: RestockDeps = defaultDeps,
): Promise<SendFollowUpResult> {
  const rid = input.purchaseRequestId;
  const opId = opIdFor(context, 'follow_up', input.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);
      const request = await readRequest(tx, context, rid);
      const earlier = await earlierEntry(tx, context, rid, opId);
      if (earlier !== null) {
        return { followUpNumber: earlier.followUpNumber ?? request.followUpCount, applied: false };
      }
      const company = companyDocSchema.safeParse((await tx.get(companyRef(context))).data());
      if (!company.success) throw new AppError('INTERNAL', 'company_unreadable');
      const nowDate = deps.clock.now();
      const availability = followUpAvailability(
        {
          status: request.status,
          createdAtMs: request.createdAt.toMillis(),
          followUpCount: request.followUpCount,
          lastFollowUpAtMs: request.lastFollowUpAt?.toMillis() ?? null,
        },
        company.data.settings.followUp,
        nowDate.getTime(),
      );
      if (!availability.ok) {
        throw new AppError(
          FOLLOW_UP_REFUSALS[availability.reason],
          undefined,
          availability.reason === 'too_soon'
            ? { availableAtMs: availability.availableAtMs }
            : undefined,
        );
      }
      await countCall(tx, context, 'sendFollowUpPerHourPerUser', nowDate.getTime());

      const now = Timestamp.fromDate(nowDate);
      const n = availability.followUpNumber;
      const version = request.version + 1;
      const patch = {
        followUpCount: n,
        lastFollowUpAt: now,
        lastFollowUpBy: context.uid,
        updatedAt: now,
        version,
      };
      purchaseRequestDocSchema.parse({ ...request, ...patch });
      tx.update(purchaseRequestRef(context, rid), patch);
      tx.create(
        historyEntryRef(context, rid, historyEntryId(version, 'follow_up')),
        purchaseRequestHistoryDocSchema.parse({
          type: 'follow_up',
          actorUid: context.uid,
          actorName: nameOf(context),
          at: now,
          opId,
          fromStatus: 'pending',
          toStatus: 'pending',
          followUpNumber: n,
        }),
      );
      deps.writeAudit(tx, context, {
        action: 'purchase_request.follow_up',
        summary: 'Followed up a low-stock report',
        targetType: 'purchase_request',
        targetId: rid,
        metadata: {
          itemId: request.itemId,
          itemName: request.itemName,
          followUpNumber: n,
          maxPerRequest: company.data.settings.followUp.maxPerRequest,
          reporter: request.requestedBy === context.uid,
        },
        requestId: input.requestId,
      });
      createEvent(tx, context, restockEventId.followUp(rid, n), {
        type: 'request.follow_up',
        dedupeKey: dedupeKey('request_follow_up', `${rid}_${String(n)}`),
        payload: {
          purchaseRequestId: rid,
          itemId: request.itemId,
          itemName: request.itemName,
          followUpNumber: n,
          reportedAtMs: request.createdAt.toMillis(),
        },
        createdAt: now,
        processing: 'pending',
      });
      return { followUpNumber: n, applied: true };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

// Withdraw and Don't order ------------------------------------------------------------------------

const CLOSE_AUDIT = {
  withdrawn: { action: 'purchase_request.withdrawn', summary: 'Withdrew a low-stock report' },
  cancelled: { action: 'purchase_request.cancelled', summary: 'Cancelled a low-stock report' },
  rejected: { action: 'purchase_request.rejected', summary: 'Decided not to order' },
} as const;

interface CloseCall {
  purchaseRequestId: string;
  requestId: string;
  reason: 'withdrawn' | 'cancelled' | 'rejected';
  note?: string | undefined;
}

/** Withdraw and Don't order share this: read, check, close, clear the item, audit. */
async function closePending(
  context: CompanyContext,
  call: CloseCall & { decide: (request: PurchaseRequestDoc) => CloseCall['reason'] },
  limit: RateLimitName,
  deps: RestockDeps,
): Promise<ClosePurchaseRequestResult> {
  const rid = call.purchaseRequestId;
  const opId = opIdFor(context, call.reason === 'rejected' ? 'reject' : 'cancel', call.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);
      const request = await readRequest(tx, context, rid);
      const earlier = await earlierEntry(tx, context, rid, opId);
      if (earlier !== null && request.closeReason !== undefined) {
        return {
          status: request.status === 'rejected' ? 'rejected' : 'cancelled',
          closeReason: request.closeReason,
          applied: false,
        };
      }
      const reason = call.decide(request);
      const action =
        reason === 'rejected'
          ? 'reject'
          : request.status === 'ordered'
            ? 'cancel_order'
            : 'withdraw';
      if (nextRequestStatus(request.status, action) === null) {
        throw new AppError(transitionRefusal(action));
      }
      const itemSnapshot = await tx.get(itemRef(context, request.itemId));
      const nowDate = deps.clock.now();
      await countCall(tx, context, limit, nowDate.getTime());

      const now = Timestamp.fromDate(nowDate);
      writeClose(tx, context, {
        purchaseRequestId: rid,
        request,
        reason,
        opId,
        now,
        decisionNote: call.note,
      });
      // Only an item that still points here; only procurement, never updatedAt or version.
      if (itemSnapshot.exists && itemSnapshot.get('procurement.requestId') === rid) {
        tx.update(itemSnapshot.ref, { procurement: NO_REQUEST });
      }
      const order = action === 'cancel_order';
      deps.writeAudit(tx, context, {
        ...(order
          ? { action: 'purchase_request.cancelled', summary: 'Cancelled an order' }
          : CLOSE_AUDIT[reason]),
        targetType: 'purchase_request',
        targetId: rid,
        // Whether a reason was given, never the reason (D-086).
        metadata: {
          itemId: request.itemId,
          itemName: request.itemName,
          ...(order ? { order: true, receivedQuantity: request.receivedQuantity } : {}),
          ...(call.note === undefined ? {} : { reasonGiven: true }),
        },
        requestId: call.requestId,
      });
      return {
        status: reason === 'rejected' ? 'rejected' : 'cancelled',
        closeReason: reason,
        applied: true,
      };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

/**
 * cancelPurchaseRequest (FR-PUR-06), class `write`. A pending report: its reporter withdraws it
 * (`withdrawn`); a manager may cancel anyone's (`cancelled`, with an optional reason). An order:
 * managers only (`cancelled`, optional reason; deliveries so far stay in stock), slice 2. Anyone
 * else is PERMISSION_DENIED, and so is a reason from an employee.
 */
export function cancelPurchaseRequest(
  context: CompanyContext,
  input: CancelInput,
  deps: RestockDeps = defaultDeps,
): Promise<ClosePurchaseRequestResult> {
  const isManager = context.role === 'manager';
  if (input.note !== undefined && !isManager) {
    return Promise.reject(new AppError('PERMISSION_DENIED', 'note_managers_only'));
  }
  return closePending(
    context,
    {
      purchaseRequestId: input.purchaseRequestId,
      requestId: input.requestId,
      reason: 'cancelled',
      note: input.note,
      decide: (request) => {
        if (request.status === 'ordered') {
          if (isManager) return 'cancelled';
          throw new AppError('PERMISSION_DENIED', 'orders_managers_only');
        }
        if (request.requestedBy === context.uid) return 'withdrawn';
        if (isManager) return 'cancelled';
        throw new AppError('PERMISSION_DENIED', 'not_reporter_or_manager');
      },
    },
    'cancelPurchaseRequestPerHourPerUser',
    deps,
  );
}

/**
 * rejectPurchaseRequest, "Don't order" (FR-PUR-06): managers only (`manage_purchasing`), class
 * `write`, on a pending report, with a reason (required; on the request only).
 */
export function rejectPurchaseRequest(
  context: CompanyContext,
  input: RejectInput,
  deps: RestockDeps = defaultDeps,
): Promise<ClosePurchaseRequestResult> {
  return closePending(
    context,
    {
      purchaseRequestId: input.purchaseRequestId,
      requestId: input.requestId,
      reason: 'rejected',
      note: input.note,
      decide: () => 'rejected',
    },
    'rejectPurchaseRequestPerHourPerUser',
    deps,
  );
}

// The archive hook --------------------------------------------------------------------------------

/**
 * Archiving an item (in archiveItem's transaction, D-125). An item on order can't be archived
 * (`assertNotOnOrder`: receive or cancel the order first); a pending report is cancelled
 * (`item_archived`) with its history entry, an audit entry and the event. archiveItem clears the
 * item's `procurement` in its own update. Restoring the item doesn't reopen it.
 */
export function closeForArchive(
  tx: Transaction,
  context: CompanyContext,
  open: OpenRestock | null,
  archive: { requestId: string; now: Timestamp },
  deps: Pick<RestockDeps, 'writeAudit'> = defaultDeps,
): void {
  if (open === null) return;
  writeClose(tx, context, {
    purchaseRequestId: open.purchaseRequestId,
    request: open.request,
    reason: 'item_archived',
    opId: opIdFor(context, 'archive', archive.requestId),
    now: archive.now,
  });
  deps.writeAudit(tx, context, {
    action: 'purchase_request.cancelled',
    summary: 'Cancelled a low-stock report: its item was archived',
    targetType: 'purchase_request',
    targetId: open.purchaseRequestId,
    metadata: {
      itemId: open.request.itemId,
      itemName: open.request.itemName,
      closeReason: 'item_archived',
    },
    requestId: archive.requestId,
  });
}

/** Refuses archiving an item whose request is ordered (D-125); before any write. */
export function assertNotOnOrder(open: OpenRestock | null): void {
  if (open?.request.status === 'ordered') throw new AppError('ITEM_ON_ORDER');
}
