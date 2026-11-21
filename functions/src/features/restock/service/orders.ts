import {
  addQuantities,
  applyAdjustment,
  arrivalDateProblem,
  audienceNamesSnapshot,
  becomesLow,
  companyDocSchema,
  fitsPrecision,
  historyEntryId,
  isLowStock,
  itemDocSchema,
  lowStockEventId,
  MAX_ARRIVAL_CHANGES,
  MAX_RECEIPTS,
  overdueFromMs,
  purchaseOrderDocSchema,
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
  restockEventId,
  supplierDocSchema,
  systemClock,
  transitionRefusal,
  usageOf,
  type ItemDoc,
  type MarkOrderedResult,
  type markOrderedInputSchema,
  type Precision,
  type Procurement,
  type PurchaseRequestDoc,
  type ReceiveItemResult,
  type receiveItemInputSchema,
  type UpdateExpectedArrivalResult,
  type updateExpectedArrivalInputSchema,
} from '@pilotbin/shared';
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { CONTENDED_MAX_ATTEMPTS } from '../../../core/transactions';
import { referenceEntryRef } from '../../catalog/repo/reference-repo';
import { createEvent } from '../../items/repo/event-repo';
import { companyRef, itemRef } from '../../items/repo/item-repo';
import { createMovement, readMovement } from '../../items/repo/movement-repo';
import { prepareLeaderboardPoint } from '../../leaderboard/repo/leaderboard-repo';
import { lowStockDedupeKey, movementIdFor } from '../../items/service/stock';
import { prepareUsageCosts, readCompanyInTransaction } from '../../items/service/usage-costs';
import { historyEntryRef, purchaseOrderRef, purchaseRequestRef } from '../repo/restock-repo';
import {
  countCall,
  dedupeKey,
  earlierEntry,
  nameOf,
  NO_REQUEST,
  opIdFor,
  purchaseRequestIdFor,
  readItem,
  readOpenRestock,
  readRequest,
  reverify,
  type RestockDeps,
} from './restock';

/**
 * Restock, slice 2 (Phase 6, D-125): ordering, changing the arrival date, receiving, on the
 * same rules as slice 1. Every call is one transaction that reads everything before it writes;
 * each request write adds one history entry, numbered by the request's new `version`. On the
 * item, ordering and date changes write only `procurement` (never `updatedAt` or `version`); a
 * delivery is a stock change (quantity, `lowStock`, `updatedAt`, `updatedBy`, never `version`).
 */

type MarkInput = z.output<typeof markOrderedInputSchema>;
type ArrivalInput = z.output<typeof updateExpectedArrivalInputSchema>;
type ReceiveInput = z.output<typeof receiveItemInputSchema>;

const defaultDeps: RestockDeps = { clock: systemClock, writeAudit };

/** The company's time zone, read in the transaction: dates are the company's (D-125). */
async function readTimeZone(tx: Transaction, context: CompanyContext): Promise<string> {
  const parsed = companyDocSchema.safeParse((await tx.get(companyRef(context))).data());
  if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
  return parsed.data.timezone;
}

/** The estimate as typed and when it becomes overdue, after the range check. */
function arrivalOf(
  input: { expectedArrivalDate: string; expectedArrivalTime?: string | undefined },
  nowMs: number,
  timeZone: string,
) {
  if (arrivalDateProblem(input.expectedArrivalDate, nowMs, timeZone) !== null) {
    throw new AppError('ARRIVAL_DATE_INVALID');
  }
  return {
    expectedArrivalDate: input.expectedArrivalDate,
    ...(input.expectedArrivalTime === undefined
      ? {}
      : { expectedArrivalTime: input.expectedArrivalTime }),
    overdueFrom: Timestamp.fromMillis(
      overdueFromMs(input.expectedArrivalDate, input.expectedArrivalTime, timeZone),
    ),
  };
}

/** The supplier picked for an order: in this company, and active. */
async function readSupplier(tx: Transaction, context: CompanyContext, id: string) {
  const snapshot = await tx.get(referenceEntryRef(context, 'supplier', id));
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  const parsed = supplierDocSchema.safeParse(snapshot.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'reference_entry_unreadable');
  if (parsed.data.status !== 'active') throw new AppError('ENTRY_ARCHIVED');
  return parsed.data.name;
}

function assertFits(quantity: number | undefined, item: ItemDoc): void {
  if (quantity !== undefined && !fitsPrecision(quantity, item.precision as Precision)) {
    throw new AppError('INVALID_INPUT');
  }
}

// markOrdered ---------------------------------------------------------------------------------------

interface Line {
  purchaseRequestId: string;
  /** null: an item nobody reported, ordered in this call (created already ordered). */
  request: PurchaseRequestDoc | null;
  itemId: string;
  item: ItemDoc;
  orderedQuantity?: number | undefined;
}

/**
 * markOrdered (FR-PUR-02, FR-PUR-03): managers only (`manage_purchasing`), class `write`. All or
 * nothing: every chosen report must still be pending (else REQUEST_NOT_PENDING and nothing is
 * written). The arrival date is from today to 365 days ahead in the company's zone; the supplier,
 * when given, must be active. Two or more make an order group. For an item nobody reported, the
 * request is created already ordered (`0001_ordered`), and the item must have no open request.
 * One audit entry for the call; one `request.ordered` event per request.
 */
export async function markOrdered(
  context: CompanyContext,
  input: MarkInput,
  deps: RestockDeps = defaultDeps,
): Promise<MarkOrderedResult> {
  const opId = opIdFor(context, 'order', input.requestId);
  const target = input.target;
  const fromItem = target.kind === 'item';
  const createdId = purchaseRequestIdFor(context, input.requestId);
  const ids = fromItem ? [createdId] : target.lines.map((l) => l.purchaseRequestId);
  return db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);

      // A retry of the same submission returns what it did.
      const [first] = ids as [string];
      if (fromItem) {
        const earlier = await tx.get(purchaseRequestRef(context, createdId));
        if (earlier.exists) {
          const made = purchaseRequestDocSchema.safeParse(earlier.data());
          if (!made.success || made.data.itemId !== target.itemId) {
            throw new AppError('INVALID_INPUT');
          }
          return { purchaseRequestIds: ids, orderId: null, applied: false };
        }
      } else {
        const firstRequest = await tx.get(purchaseRequestRef(context, first));
        if (firstRequest.exists && (await earlierEntry(tx, context, first, opId)) !== null) {
          const orderId = firstRequest.get('orderId') as string | undefined;
          return { purchaseRequestIds: ids, orderId: orderId ?? null, applied: false };
        }
      }

      const nowDate = deps.clock.now();
      const timeZone = await readTimeZone(tx, context);
      const arrival = arrivalOf(input, nowDate.getTime(), timeZone);
      const supplierName =
        input.supplierId === undefined
          ? undefined
          : await readSupplier(tx, context, input.supplierId);

      const lines: Line[] = [];
      if (fromItem) {
        const item = await readItem(tx, context, target.itemId);
        if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
        const open = await readOpenRestock(tx, context, item);
        if (open !== null) {
          throw new AppError('REQUEST_ALREADY_OPEN', undefined, {
            purchaseRequestId: open.purchaseRequestId,
          });
        }
        lines.push({
          purchaseRequestId: createdId,
          request: null,
          itemId: target.itemId,
          item,
          orderedQuantity: target.orderedQuantity,
        });
      } else {
        const requests = await tx.getAll(
          ...target.lines.map((l) => purchaseRequestRef(context, l.purchaseRequestId)),
        );
        const parsed = requests.map((snapshot) => {
          if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
          const request = purchaseRequestDocSchema.safeParse(snapshot.data());
          if (!request.success) throw new AppError('INTERNAL', 'purchase_request_unreadable');
          if (request.data.status !== 'pending') throw new AppError(transitionRefusal('order'));
          return request.data;
        });
        const items = await tx.getAll(...parsed.map((r) => itemRef(context, r.itemId)));
        target.lines.forEach((line, i) => {
          const request = parsed[i] as PurchaseRequestDoc;
          const snapshot = items[i];
          if (snapshot?.exists !== true) throw new AppError('ENTRY_NOT_FOUND');
          const item = itemDocSchema.safeParse(snapshot.data());
          if (!item.success) throw new AppError('INTERNAL', 'item_unreadable');
          lines.push({
            purchaseRequestId: line.purchaseRequestId,
            request,
            itemId: request.itemId,
            item: item.data,
            orderedQuantity: line.orderedQuantity,
          });
        });
      }
      for (const line of lines) assertFits(line.orderedQuantity, line.item);
      await countCall(tx, context, 'markOrderedPerHourPerUser', nowDate.getTime());

      const now = Timestamp.fromDate(nowDate);
      const orderId =
        lines.length >= 2 ? deriveRequestDocId(context, 'purchase_order', input.requestId) : null;
      const ordered = {
        status: 'ordered' as const,
        orderedBy: context.uid,
        orderedByName: nameOf(context),
        orderedAt: now,
        ...arrival,
        ...(input.supplierId === undefined
          ? {}
          : { supplierId: input.supplierId, supplierName: supplierName as string }),
        ...(orderId === null ? {} : { orderId }),
      };
      for (const line of lines) {
        const rid = line.purchaseRequestId;
        const quantity =
          line.orderedQuantity === undefined ? {} : { orderedQuantity: line.orderedQuantity };
        const version = line.request === null ? 1 : line.request.version + 1;
        if (line.request === null) {
          tx.create(
            purchaseRequestRef(context, rid),
            purchaseRequestDocSchema.parse({
              itemId: line.itemId,
              itemName: line.item.name,
              unit: line.item.unit,
              precision: line.item.precision,
              requestedBy: context.uid,
              requestedByName: nameOf(context),
              createdAt: now,
              followUpCount: 0,
              arrivalChangeCount: 0,
              receivedQuantity: 0,
              receiptCount: 0,
              ...ordered,
              ...quantity,
              updatedAt: now,
              version,
            }),
          );
        } else {
          const patch = { ...ordered, ...quantity, updatedAt: now, version };
          purchaseRequestDocSchema.parse({ ...line.request, ...patch });
          tx.update(purchaseRequestRef(context, rid), patch);
        }
        tx.create(
          historyEntryRef(context, rid, historyEntryId(version, 'ordered')),
          purchaseRequestHistoryDocSchema.parse({
            type: 'ordered',
            actorUid: context.uid,
            actorName: nameOf(context),
            at: now,
            opId,
            ...(line.request === null ? {} : { fromStatus: 'pending' }),
            toStatus: 'ordered',
            ...(line.orderedQuantity === undefined ? {} : { quantity: line.orderedQuantity }),
            expectedArrivalDate: arrival.expectedArrivalDate,
            ...(arrival.expectedArrivalTime === undefined
              ? {}
              : { expectedArrivalTime: arrival.expectedArrivalTime }),
          }),
        );
        // Only procurement: never updatedAt or version (D-125).
        const reportedAt = line.item.procurement.reportedAt;
        const procurement: Procurement = {
          state: 'ordered',
          requestId: rid,
          ...(reportedAt === undefined || line.request === null ? {} : { reportedAt }),
          orderedAt: now,
          ...arrival,
        };
        tx.update(itemRef(context, line.itemId), { procurement });
        createEvent(tx, context, restockEventId.ordered(rid), {
          type: 'request.ordered',
          dedupeKey: dedupeKey('request_ordered', rid),
          payload: {
            purchaseRequestId: rid,
            itemId: line.itemId,
            itemName: line.item.name,
            expectedArrivalDate: arrival.expectedArrivalDate,
            overdueFromMs: arrival.overdueFrom.toMillis(),
            requestedBy: line.request?.requestedBy ?? context.uid,
            ...(orderId === null ? {} : { orderId }),
          },
          createdAt: now,
          processing: 'pending',
        });
      }
      if (orderId !== null) {
        tx.create(
          purchaseOrderRef(context, orderId),
          purchaseOrderDocSchema.parse({
            requestIds: ids,
            itemCount: ids.length,
            ...(input.supplierId === undefined
              ? {}
              : { supplierId: input.supplierId, supplierName }),
            ...arrival,
            orderedBy: context.uid,
            orderedByName: nameOf(context),
            orderedAt: now,
            createdAt: now,
          }),
        );
      }
      deps.writeAudit(tx, context, {
        action: 'purchase_request.ordered',
        summary: lines.length === 1 ? 'Marked an item as ordered' : 'Marked items as ordered',
        ...(orderId === null
          ? { targetType: 'purchase_request', targetId: first }
          : { targetType: 'purchase_order', targetId: orderId }),
        metadata: {
          itemCount: lines.length,
          // The names as ordered, capped like D-111's (500 characters, "+N").
          itemNames: audienceNamesSnapshot(lines.map((l) => l.item.name)),
          expectedArrivalDate: arrival.expectedArrivalDate,
          ...(arrival.expectedArrivalTime === undefined
            ? {}
            : { expectedArrivalTime: arrival.expectedArrivalTime }),
          ...(supplierName === undefined ? {} : { supplierName }),
          ...(fromItem ? { unreported: true } : {}),
        },
        requestId: input.requestId,
      });
      return { purchaseRequestIds: ids, orderId, applied: true };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

// updateExpectedArrival -------------------------------------------------------------------------------

/**
 * updateExpectedArrival (FR-PUR-02): managers only, class `write`, on an order; at most 10 changes
 * (ARRIVAL_CHANGE_LIMIT_REACHED). The same date and time again changes nothing. Writes the request,
 * a history entry, the item's `procurement` (only), an audit entry (from → to) and the
 * `request.eta_changed` event.
 */
export async function updateExpectedArrival(
  context: CompanyContext,
  input: ArrivalInput,
  deps: RestockDeps = defaultDeps,
): Promise<UpdateExpectedArrivalResult> {
  const rid = input.purchaseRequestId;
  const opId = opIdFor(context, 'arrival', input.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);
      const request = await readRequest(tx, context, rid);
      if ((await earlierEntry(tx, context, rid, opId)) !== null) {
        return { changed: true, applied: false };
      }
      if (request.status !== 'ordered') throw new AppError(transitionRefusal('change_arrival'));
      const nowDate = deps.clock.now();
      const arrival = arrivalOf(input, nowDate.getTime(), await readTimeZone(tx, context));
      if (
        arrival.expectedArrivalDate === request.expectedArrivalDate &&
        input.expectedArrivalTime === request.expectedArrivalTime
      ) {
        return { changed: false, applied: true };
      }
      if (request.arrivalChangeCount >= MAX_ARRIVAL_CHANGES) {
        throw new AppError('ARRIVAL_CHANGE_LIMIT_REACHED');
      }
      const itemSnapshot = await tx.get(itemRef(context, request.itemId));
      await countCall(tx, context, 'updateExpectedArrivalPerHourPerUser', nowDate.getTime());

      const now = Timestamp.fromDate(nowDate);
      const version = request.version + 1;
      const time = arrival.expectedArrivalTime ?? FieldValue.delete();
      const merged: Record<string, unknown> = {
        ...request,
        ...arrival,
        arrivalChangeCount: request.arrivalChangeCount + 1,
        updatedAt: now,
        version,
      };
      if (arrival.expectedArrivalTime === undefined) delete merged['expectedArrivalTime'];
      purchaseRequestDocSchema.parse(merged);
      tx.update(purchaseRequestRef(context, rid), {
        expectedArrivalDate: arrival.expectedArrivalDate,
        expectedArrivalTime: time,
        overdueFrom: arrival.overdueFrom,
        arrivalChangeCount: request.arrivalChangeCount + 1,
        updatedAt: now,
        version,
      });
      tx.create(
        historyEntryRef(context, rid, historyEntryId(version, 'arrival_changed')),
        purchaseRequestHistoryDocSchema.parse({
          type: 'arrival_changed',
          actorUid: context.uid,
          actorName: nameOf(context),
          at: now,
          opId,
          fromStatus: 'ordered',
          toStatus: 'ordered',
          expectedArrivalDate: arrival.expectedArrivalDate,
          ...(arrival.expectedArrivalTime === undefined
            ? {}
            : { expectedArrivalTime: arrival.expectedArrivalTime }),
        }),
      );
      // Only procurement, and only on an item that still points here.
      if (itemSnapshot.exists && itemSnapshot.get('procurement.requestId') === rid) {
        tx.update(itemSnapshot.ref, {
          'procurement.expectedArrivalDate': arrival.expectedArrivalDate,
          'procurement.expectedArrivalTime': time,
          'procurement.overdueFrom': arrival.overdueFrom,
        });
      }
      deps.writeAudit(tx, context, {
        action: 'purchase_request.arrival_changed',
        summary: 'Changed an arrival date',
        targetType: 'purchase_request',
        targetId: rid,
        metadata: {
          itemId: request.itemId,
          itemName: request.itemName,
          fromDate: request.expectedArrivalDate ?? null,
          fromTime: request.expectedArrivalTime ?? null,
          toDate: arrival.expectedArrivalDate,
          toTime: arrival.expectedArrivalTime ?? null,
          changeNumber: request.arrivalChangeCount + 1,
        },
        requestId: input.requestId,
      });
      createEvent(tx, context, restockEventId.etaChanged(rid, version), {
        type: 'request.eta_changed',
        dedupeKey: dedupeKey('request_eta', `${rid}_${String(version)}`),
        payload: {
          purchaseRequestId: rid,
          itemId: request.itemId,
          itemName: request.itemName,
          expectedArrivalDate: arrival.expectedArrivalDate,
          overdueFromMs: arrival.overdueFrom.toMillis(),
          requestedBy: request.requestedBy,
        },
        createdAt: now,
        processing: 'pending',
      });
      return { changed: true, applied: true };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

// receiveItem -----------------------------------------------------------------------------------------

/**
 * receiveItem (FR-PUR-04): any active member (`receive_items`), class `write`, on an order.
 * - The quantity is added through a `delivery` movement (`refId`: the request; usage counts it as
 *   received, D-101; the ID as a manual change's, so a retry finds it) and the item's quantity,
 *   `lowStock`, `updatedAt` and `updatedBy` (never `version`). A delivery never answers a count
 *   check (D-093): the item's confirm fields stay.
 * - Complete: the request is `received` and the item's `procurement` cleared. Partial: it stays
 *   ordered, with `receivedSoFar`. The 20th delivery must complete it (RECEIPT_LIMIT_REACHED).
 * - Quantity 0 only with `complete` on an order that has received something: it closes the order
 *   without a movement ("the rest isn't coming").
 * - `expectedQuantity` (the Update dialog's counted value): QUANTITY_CHANGED if the stock moved.
 * - A second "complete" finds the order received: REQUEST_NOT_ORDERED.
 */
export async function receiveItem(
  context: CompanyContext,
  input: ReceiveInput,
  deps: RestockDeps = defaultDeps,
): Promise<ReceiveItemResult> {
  const rid = input.purchaseRequestId;
  const opId = opIdFor(context, 'receive', input.requestId);
  const movementId = movementIdFor(context, input.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);
      const request = await readRequest(tx, context, rid);
      const item = await readItem(tx, context, request.itemId);
      if ((await earlierEntry(tx, context, rid, opId)) !== null) {
        const made = await readMovement(tx, context, movementId);
        return {
          movementId: made === null ? null : movementId,
          applied: false,
          quantity: item.quantity,
          lowStock: item.lowStock,
          receivedQuantity: request.receivedQuantity,
          status: request.status === 'received' ? 'received' : 'ordered',
        };
      }
      if (request.status !== 'ordered') {
        throw new AppError(
          transitionRefusal(input.complete ? 'receive_complete' : 'receive_partial'),
        );
      }
      if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
      const precision = item.precision as Precision;
      if (!fitsPrecision(input.quantity, precision)) throw new AppError('INVALID_INPUT');
      if (input.quantity === 0 && !(input.complete && request.receiptCount > 0)) {
        throw new AppError('INVALID_INPUT', 'receive_zero');
      }
      if (!input.complete && request.receiptCount >= MAX_RECEIPTS - 1) {
        throw new AppError('RECEIPT_LIMIT_REACHED');
      }
      if (input.expectedQuantity !== undefined && input.expectedQuantity !== item.quantity) {
        throw new AppError('QUANTITY_CHANGED');
      }
      const outcome =
        input.quantity === 0
          ? null
          : applyAdjustment(
              item.quantity,
              { mode: 'delta', delta: input.quantity },
              precision,
              true,
            );
      if (outcome !== null && !outcome.ok)
        throw new AppError('INVALID_INPUT', `receive_${outcome.reason}`);
      const nowDate = deps.clock.now();
      const now = Timestamp.fromDate(nowDate);
      const usage =
        outcome === null
          ? null
          : usageOf({ delta: outcome.delta, source: { type: 'delivery' } }, now);
      // Usage analytics (D-195), read before the counter below writes: the item's cost now, its
      // month, and the company's zone and currency.
      const company = usage === null ? null : await readCompanyInTransaction(tx, context);
      const writeUsageCosts =
        usage === null || company === null
          ? null
          : await prepareUsageCosts(tx, context, {
              movementId,
              itemId: request.itemId,
              unit: item.unit,
              precision,
              usage,
              pricing: { kind: 'current' },
              company,
              now,
            });
      // A delivery that adds stock is an employee's point (D-201); closing without stock isn't.
      const writePoint =
        company === null
          ? null
          : await prepareLeaderboardPoint(tx, context, { timeZone: company.timezone, now });
      await countCall(tx, context, 'receiveItemPerHourPerUser', nowDate.getTime());

      const newQuantity = outcome === null ? item.quantity : outcome.newQuantity;
      const lowStock = isLowStock(newQuantity, item.minQuantity);
      const received = addQuantities(request.receivedQuantity, input.quantity, precision);
      const pointsHere = item.procurement.requestId === rid;
      const procurement: Procurement = input.complete
        ? NO_REQUEST
        : { ...item.procurement, receivedSoFar: received };

      if (outcome !== null) {
        createMovement(tx, context, movementId, {
          itemId: request.itemId,
          itemName: item.name,
          unit: item.unit,
          previousQuantity: item.quantity,
          newQuantity,
          delta: outcome.delta,
          source: { type: 'delivery', refId: rid },
          mode: 'delta',
          performedBy: context.uid,
          performedByName: nameOf(context),
          requestId: input.requestId,
          ...(input.note === undefined ? {} : { note: input.note }),
          usage: usage ?? usageOf({ delta: outcome.delta, source: { type: 'delivery' } }, now),
          createdAt: now,
        });
        writeUsageCosts?.(tx);
        writePoint?.(tx);
        tx.update(itemRef(context, request.itemId), {
          quantity: newQuantity,
          lowStock,
          updatedAt: now,
          updatedBy: context.uid,
          ...(item.usageFrom === undefined ? { usageFrom: now } : {}),
          ...(pointsHere ? { procurement } : {}),
        });
      } else if (pointsHere) {
        // Closed without stock: only procurement (D-125).
        tx.update(itemRef(context, request.itemId), { procurement });
      }

      const version = request.version + 1;
      const patch = {
        receivedQuantity: received,
        receiptCount: request.receiptCount + 1,
        lastReceivedAt: now,
        lastReceivedBy: context.uid,
        lastReceivedByName: nameOf(context),
        ...(input.complete
          ? {
              status: 'received' as const,
              closedAt: now,
              closedBy: context.uid,
              closedByName: nameOf(context),
              closeReason: 'received' as const,
            }
          : {}),
        updatedAt: now,
        version,
      };
      purchaseRequestDocSchema.parse({ ...request, ...patch });
      tx.update(purchaseRequestRef(context, rid), patch);
      const type = input.complete ? 'received_complete' : 'received_partial';
      tx.create(
        historyEntryRef(context, rid, historyEntryId(version, type)),
        purchaseRequestHistoryDocSchema.parse({
          type,
          actorUid: context.uid,
          actorName: nameOf(context),
          at: now,
          opId,
          fromStatus: 'ordered',
          toStatus: input.complete ? 'received' : 'ordered',
          quantity: input.quantity,
        }),
      );
      deps.writeAudit(tx, context, {
        action: 'purchase_request.received',
        summary: input.complete ? 'Received an order' : 'Received part of an order',
        targetType: 'purchase_request',
        targetId: rid,
        metadata: {
          itemId: request.itemId,
          itemName: request.itemName,
          quantity: input.quantity,
          unit: request.unit,
          complete: input.complete,
          receivedQuantity: received,
        },
        requestId: input.requestId,
      });
      createEvent(tx, context, restockEventId.received(rid, version), {
        type: 'request.received',
        dedupeKey: dedupeKey('request_received', `${rid}_${String(version)}`),
        payload: {
          purchaseRequestId: rid,
          itemId: request.itemId,
          itemName: request.itemName,
          quantity: input.quantity,
          complete: input.complete,
          receivedQuantity: received,
          requestedBy: request.requestedBy,
          ...(outcome === null ? {} : { movementId }),
        },
        createdAt: now,
        processing: 'pending',
      });
      // FR-LOW-04: only a change that makes the item low writes the event. A delivery adds, so it
      // never does; kept so a delivery follows the stock rules exactly.
      if (outcome !== null && becomesLow(item.quantity, newQuantity, item.minQuantity)) {
        createEvent(tx, context, lowStockEventId(request.itemId, movementId), {
          type: 'item.low_stock',
          dedupeKey: lowStockDedupeKey(request.itemId, movementId),
          payload: {
            itemId: request.itemId,
            itemName: item.name,
            unit: item.unit,
            quantity: newQuantity,
            minQuantity: item.minQuantity,
            movementId,
          },
          createdAt: now,
          processing: 'pending',
        });
      }
      return {
        movementId: outcome === null ? null : movementId,
        applied: true,
        quantity: newQuantity,
        lowStock,
        receivedQuantity: received,
        status: input.complete ? 'received' : 'ordered',
      };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}
