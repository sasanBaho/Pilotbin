import { z } from 'zod';

import { MAX_QUANTITY } from '../quantity/precision';
import { arrivalDateSchema, arrivalTimeSchema } from './arrival';
import {
  precisionSchema,
  requestIdSchema,
  timestampSchema,
  uidSchema,
  unitLabelSchema,
} from './common';
import { boundedTextSchema } from './company-profile';
import { FOLLOW_UP_MAX_PER_REQUEST } from './documents';
import { companyIdSchema } from './ids';
import { autoIdSchema } from './inventory';

/**
 * Restock (Phase 6, D-125): low-stock reports, orders and deliveries. Server-written only; every
 * active member reads them (transparency, D-026). On screens the family is "Restock": a
 * low-stock report, once ordered an order; never "request", "confirm" or "check" (D-125).
 */

// Limits ------------------------------------------------------------------------------------------

/** The report's note and the manager's decision note: plain single-line text (D-086's rules). */
export const RESTOCK_NOTE_MAX = 200;
export const restockNoteSchema = boundedTextSchema(1, RESTOCK_NOTE_MAX);

/** Deliveries per order: the 20th must complete or close it (D-125). */
export const MAX_RECEIPTS = 20;
/** Arrival-date changes per order (D-125). */
export const MAX_ARRIVAL_CHANGES = 10;
/** Requests one Mark as ordered may order; two or more make an order group (FR-PUR-03). */
export const MARK_ORDERED_MAX = 50;

/**
 * The most writes a request can have, each with one history entry: the report, 20 follow-ups,
 * the order, 10 date changes and 20 deliveries (the last completes it); or 19 deliveries and a
 * cancel. So a request's history is one read of at most 52 documents, and `version` ≤ 52.
 */
export const HISTORY_MAX = 1 + FOLLOW_UP_MAX_PER_REQUEST + 1 + MAX_ARRIVAL_CHANGES + MAX_RECEIPTS;

const quantity = z.number().refine((v) => Number.isFinite(v) && v >= 0 && v <= MAX_QUANTITY, {
  error: 'Expected a quantity.',
});
/** A quantity someone asks for or orders: more than 0. Its decimals are checked by the server. */
const positiveQuantity = z.number().positive().max(MAX_QUANTITY);
const nameSnapshot = z.string().max(80);

// Statuses ----------------------------------------------------------------------------------------

export const PURCHASE_REQUEST_STATUSES = [
  'pending',
  'ordered',
  'received',
  'rejected',
  'cancelled',
] as const;
export type PurchaseRequestStatus = (typeof PURCHASE_REQUEST_STATUSES)[number];
export const OPEN_REQUEST_STATUSES = ['pending', 'ordered'] as const;

/**
 * Why a request closed. `withdrawn`: its reporter withdrew it; `cancelled`: a manager cancelled
 * someone else's report, or an order; `item_archived`: archiving the item cancelled its pending
 * report (an item on order can't be archived, D-125).
 */
export const CLOSE_REASONS = [
  'received',
  'rejected',
  'withdrawn',
  'cancelled',
  'item_archived',
] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

const STATUS_OF_REASON: Record<CloseReason, PurchaseRequestStatus> = {
  received: 'received',
  rejected: 'rejected',
  withdrawn: 'cancelled',
  cancelled: 'cancelled',
  item_archived: 'cancelled',
};

// The request -------------------------------------------------------------------------------------

/**
 * companies/{cid}/purchaseRequests/{id}: one low-stock report and, once ordered, its order line
 * (DATABASE_SCHEMA §3.12, D-125). One open request per item; the item's `procurement` mirrors it.
 * The notes stay here only: never in history, audit entries, Activity, events or logs.
 */
export const purchaseRequestDocSchema = z
  .strictObject({
    itemId: autoIdSchema,
    /** Snapshots at report time. */
    itemName: z.string().min(1).max(120),
    unit: unitLabelSchema,
    precision: precisionSchema,
    status: z.enum(PURCHASE_REQUEST_STATUSES),
    requestedBy: uidSchema,
    requestedByName: nameSnapshot,
    createdAt: timestampSchema,
    suggestedQuantity: positiveQuantity.optional(),
    note: restockNoteSchema.optional(),
    /** Follow-ups by anyone (D-125: any active member), against the company's limits. */
    followUpCount: z.number().int().min(0).max(FOLLOW_UP_MAX_PER_REQUEST),
    lastFollowUpAt: timestampSchema.optional(),
    lastFollowUpBy: uidSchema.optional(),
    // Set by Mark as ordered (slice 2).
    orderedBy: uidSchema.optional(),
    orderedByName: nameSnapshot.optional(),
    orderedAt: timestampSchema.optional(),
    orderedQuantity: positiveQuantity.optional(),
    supplierId: autoIdSchema.optional(),
    supplierName: z.string().min(1).max(120).optional(),
    orderId: autoIdSchema.optional(),
    expectedArrivalDate: arrivalDateSchema.optional(),
    expectedArrivalTime: arrivalTimeSchema.optional(),
    /** When it becomes overdue: the end of that date in the company's zone, or that time. */
    overdueFrom: timestampSchema.optional(),
    arrivalChangeCount: z.number().int().min(0).max(MAX_ARRIVAL_CHANGES),
    // Deliveries (slice 2).
    receivedQuantity: quantity,
    receiptCount: z.number().int().min(0).max(MAX_RECEIPTS),
    lastReceivedAt: timestampSchema.optional(),
    lastReceivedBy: uidSchema.optional(),
    lastReceivedByName: nameSnapshot.optional(),
    // Closing.
    closedAt: timestampSchema.optional(),
    closedBy: uidSchema.optional(),
    closedByName: nameSnapshot.optional(),
    closeReason: z.enum(CLOSE_REASONS).optional(),
    /** Don't order's reason (required), or a manager's cancel (optional). */
    decisionNote: restockNoteSchema.optional(),
    updatedAt: timestampSchema,
    /** One more per write; each write adds exactly one history entry, numbered by it. */
    version: z.number().int().min(1).max(HISTORY_MAX),
  })
  .refine((r) => (r.followUpCount === 0) === (r.lastFollowUpAt === undefined), {
    error: 'The last follow-up is recorded exactly when there has been one.',
  })
  .refine((r) => (r.lastFollowUpAt === undefined) === (r.lastFollowUpBy === undefined), {
    error: 'A follow-up names who sent it.',
  })
  .refine(
    (r) => {
      const ordered = [
        r.orderedBy,
        r.orderedByName,
        r.orderedAt,
        r.expectedArrivalDate,
        r.overdueFrom,
      ];
      // Pending and its closings (rejected, withdrawn, archived) were never ordered.
      const wasOrdered = ordered.every((field) => field !== undefined);
      const never = ordered.every((field) => field === undefined);
      if (r.status === 'pending') return never;
      if (r.status === 'ordered' || r.status === 'received') return wasOrdered;
      return wasOrdered || never;
    },
    {
      error:
        'An order has who, when and its arrival date; a report that was never ordered has none.',
    },
  )
  .refine((r) => r.expectedArrivalTime === undefined || r.expectedArrivalDate !== undefined, {
    error: 'A time goes with a date.',
  })
  .refine(
    (r) =>
      r.orderedAt !== undefined ||
      (r.orderedQuantity === undefined &&
        r.supplierId === undefined &&
        r.supplierName === undefined &&
        r.orderId === undefined &&
        r.arrivalChangeCount === 0 &&
        r.receivedQuantity === 0 &&
        r.receiptCount === 0),
    { error: 'Only an order has order details or deliveries.' },
  )
  .refine((r) => (r.supplierId === undefined) === (r.supplierName === undefined), {
    error: 'A supplier has its name snapshot.',
  })
  .refine(
    (r) =>
      (r.receiptCount === 0) ===
      (r.lastReceivedAt === undefined &&
        r.lastReceivedBy === undefined &&
        r.lastReceivedByName === undefined),
    { error: 'The last delivery is recorded exactly when there has been one.' },
  )
  .refine(
    (r) => {
      const closing = [r.closedAt, r.closedBy, r.closedByName, r.closeReason];
      const open = r.status === 'pending' || r.status === 'ordered';
      return open
        ? closing.every((field) => field === undefined)
        : closing.every((field) => field !== undefined) &&
            r.closeReason !== undefined &&
            STATUS_OF_REASON[r.closeReason] === r.status;
    },
    {
      error:
        'A closed request says when, by whom and why, matching its status; an open one doesn’t.',
    },
  )
  .refine(
    (r) =>
      r.status === 'rejected'
        ? r.decisionNote !== undefined
        : r.decisionNote === undefined || r.status === 'cancelled',
    { error: 'Don’t order needs a reason; only a rejected or cancelled request has one.' },
  )
  .refine((r) => r.closeReason !== 'item_archived' || r.orderedAt === undefined, {
    error: 'Archiving cancels only a report that was never ordered.',
  });
export type PurchaseRequestDoc = z.infer<typeof purchaseRequestDocSchema>;

// History -----------------------------------------------------------------------------------------

export const HISTORY_TYPES = [
  'reported',
  'follow_up',
  'ordered',
  'arrival_changed',
  'received_partial',
  'received_complete',
  'rejected',
  'withdrawn',
  'cancelled',
  'item_archived',
] as const;
export type HistoryType = (typeof HISTORY_TYPES)[number];

/**
 * companies/{cid}/purchaseRequests/{id}/history/{entryId}: append-only (FR-PUR-07). Who, when
 * and what changed; never a note. `opId` is derived from the caller and the submission's
 * requestId, so a retried call finds the entry it wrote (one indexed read).
 */
export const purchaseRequestHistoryDocSchema = z.strictObject({
  type: z.enum(HISTORY_TYPES),
  actorUid: uidSchema,
  actorName: nameSnapshot,
  at: timestampSchema,
  opId: z.string().regex(/^[A-Za-z0-9]{20}$/),
  fromStatus: z.enum(PURCHASE_REQUEST_STATUSES).optional(),
  toStatus: z.enum(PURCHASE_REQUEST_STATUSES),
  quantity: quantity.optional(),
  expectedArrivalDate: arrivalDateSchema.optional(),
  expectedArrivalTime: arrivalTimeSchema.optional(),
  /** On a follow-up: which one it was (1–20). */
  followUpNumber: z.number().int().min(1).max(FOLLOW_UP_MAX_PER_REQUEST).optional(),
});
export type PurchaseRequestHistoryDoc = z.infer<typeof purchaseRequestHistoryDocSchema>;

/**
 * A history entry's ID: the request's version after the write, zero-padded, and the type, e.g.
 * "0007_ordered". A retried transaction writes the same ID, and ID order is write order.
 */
export function historyEntryId(version: number, type: HistoryType): string {
  return `${String(version).padStart(4, '0')}_${type}`;
}

// Orders (slice 2) --------------------------------------------------------------------------------

/**
 * companies/{cid}/purchaseOrders/{orderId}: requests ordered together, two or more (FR-PUR-03).
 * Written once by Mark as ordered and never changed: each request keeps its own estimate and
 * status. No order number (no per-company counter document, AI guide rule 17).
 */
export const purchaseOrderDocSchema = z
  .strictObject({
    requestIds: z
      .array(autoIdSchema)
      .min(2)
      .max(MARK_ORDERED_MAX)
      .refine((ids) => new Set(ids).size === ids.length, { error: 'A request is listed twice.' }),
    itemCount: z.number().int().min(2).max(MARK_ORDERED_MAX),
    supplierId: autoIdSchema.optional(),
    supplierName: z.string().min(1).max(120).optional(),
    expectedArrivalDate: arrivalDateSchema,
    expectedArrivalTime: arrivalTimeSchema.optional(),
    overdueFrom: timestampSchema,
    orderedBy: uidSchema,
    orderedByName: nameSnapshot,
    orderedAt: timestampSchema,
    createdAt: timestampSchema,
  })
  .refine((o) => o.itemCount === o.requestIds.length, { error: 'itemCount counts the requests.' })
  .refine((o) => (o.supplierId === undefined) === (o.supplierName === undefined), {
    error: 'A supplier has its name snapshot.',
  });
export type PurchaseOrderDoc = z.infer<typeof purchaseOrderDocSchema>;

// Callables (slice 1) -----------------------------------------------------------------------------

/**
 * reportLowStock (FR-LOW-02): any active member, on an active item with no open request. One
 * request ID per submission: a retry returns the report it made.
 */
export const reportLowStockInputSchema = z.strictObject({
  companyId: companyIdSchema,
  itemId: autoIdSchema,
  requestId: requestIdSchema,
  suggestedQuantity: positiveQuantity.optional(),
  note: restockNoteSchema.optional(),
});
export type ReportLowStockInput = z.input<typeof reportLowStockInputSchema>;

/** `created: false` on a retry of the same submission. */
export const reportLowStockResultSchema = z.strictObject({
  purchaseRequestId: autoIdSchema,
  created: z.boolean(),
});
export type ReportLowStockResult = z.infer<typeof reportLowStockResultSchema>;

/** sendFollowUp (FR-LOW-03 as amended by D-125): any active member, on a pending report. */
export const sendFollowUpInputSchema = z.strictObject({
  companyId: companyIdSchema,
  purchaseRequestId: autoIdSchema,
  requestId: requestIdSchema,
});
export type SendFollowUpInput = z.input<typeof sendFollowUpInputSchema>;

/** Which follow-up it was (1–20); `applied: false` on a retry. */
export const sendFollowUpResultSchema = z.strictObject({
  followUpNumber: z.number().int().min(1).max(FOLLOW_UP_MAX_PER_REQUEST),
  applied: z.boolean(),
});
export type SendFollowUpResult = z.infer<typeof sendFollowUpResultSchema>;

/**
 * cancelPurchaseRequest, slice 1: withdraw a pending report (its reporter, or any manager). A
 * note is a manager's only. Cancelling an order comes with slice 2.
 */
export const cancelPurchaseRequestInputSchema = z.strictObject({
  companyId: companyIdSchema,
  purchaseRequestId: autoIdSchema,
  requestId: requestIdSchema,
  note: restockNoteSchema.optional(),
});
export type CancelPurchaseRequestInput = z.input<typeof cancelPurchaseRequestInputSchema>;

/** rejectPurchaseRequest ("Don't order"): managers only, on a pending report; the reason is required. */
export const rejectPurchaseRequestInputSchema = z.strictObject({
  companyId: companyIdSchema,
  purchaseRequestId: autoIdSchema,
  requestId: requestIdSchema,
  note: restockNoteSchema,
});
export type RejectPurchaseRequestInput = z.input<typeof rejectPurchaseRequestInputSchema>;

/** How a request closed; `applied: false` on a retry. */
export const closePurchaseRequestResultSchema = z.strictObject({
  status: z.enum(['rejected', 'cancelled']),
  closeReason: z.enum(CLOSE_REASONS),
  applied: z.boolean(),
});
export type ClosePurchaseRequestResult = z.infer<typeof closePurchaseRequestResultSchema>;

// Callables (slice 2) -----------------------------------------------------------------------------

const arrival = {
  expectedArrivalDate: arrivalDateSchema,
  expectedArrivalTime: arrivalTimeSchema.optional(),
};

/**
 * markOrdered (FR-PUR-02, FR-PUR-03): managers only. Either pending reports (1–50, no repeats,
 * each with an optional ordered quantity), or an item nobody reported, which is created already
 * ordered (D-125, question 18). The arrival date is required; the time and the supplier are
 * optional. Two or more requests make an order group. All or nothing.
 */
export const markOrderedInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  target: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('requests'),
      lines: z
        .array(
          z.strictObject({
            purchaseRequestId: autoIdSchema,
            orderedQuantity: positiveQuantity.optional(),
          }),
        )
        .min(1)
        .max(MARK_ORDERED_MAX)
        .refine((lines) => new Set(lines.map((l) => l.purchaseRequestId)).size === lines.length, {
          error: 'A request is listed twice.',
        }),
    }),
    z.strictObject({
      kind: z.literal('item'),
      itemId: autoIdSchema,
      orderedQuantity: positiveQuantity.optional(),
    }),
  ]),
  ...arrival,
  supplierId: autoIdSchema.optional(),
});
export type MarkOrderedInput = z.input<typeof markOrderedInputSchema>;

/** The requests now ordered, in the order given; the group when there are two or more. */
export const markOrderedResultSchema = z.strictObject({
  purchaseRequestIds: z.array(autoIdSchema).min(1).max(MARK_ORDERED_MAX),
  orderId: autoIdSchema.nullable(),
  applied: z.boolean(),
});
export type MarkOrderedResult = z.infer<typeof markOrderedResultSchema>;

/** updateExpectedArrival (FR-PUR-02): managers only, on an order; at most 10 changes. */
export const updateExpectedArrivalInputSchema = z.strictObject({
  companyId: companyIdSchema,
  purchaseRequestId: autoIdSchema,
  requestId: requestIdSchema,
  ...arrival,
});
export type UpdateExpectedArrivalInput = z.input<typeof updateExpectedArrivalInputSchema>;

/** `changed: false` when the date and time were already these; `applied: false` on a retry. */
export const updateExpectedArrivalResultSchema = z.strictObject({
  changed: z.boolean(),
  applied: z.boolean(),
});
export type UpdateExpectedArrivalResult = z.infer<typeof updateExpectedArrivalResultSchema>;

/**
 * receiveItem (FR-PUR-04): any active member, on an order. `quantity` is what arrived (added to
 * the stock as a `delivery` movement); 0 only with `complete` on an order that has received
 * something ("the rest isn't coming"). `expectedQuantity` is the quantity the person saw: if it
 * changed meanwhile, QUANTITY_CHANGED (the Update dialog's counted value, D-087). The note goes on
 * the movement only (D-086).
 */
export const receiveItemInputSchema = z.strictObject({
  companyId: companyIdSchema,
  purchaseRequestId: autoIdSchema,
  requestId: requestIdSchema,
  quantity: z.number().min(0).max(MAX_QUANTITY),
  complete: z.boolean(),
  expectedQuantity: z.number().min(-MAX_QUANTITY).max(MAX_QUANTITY).optional(),
  note: restockNoteSchema.optional(),
});
export type ReceiveItemInput = z.input<typeof receiveItemInputSchema>;

/** The delivery (null for a close without stock) and the item and order as they are now. */
export const receiveItemResultSchema = z.strictObject({
  movementId: z
    .string()
    .regex(/^mv_[A-Za-z0-9]{20}$/)
    .nullable(),
  applied: z.boolean(),
  quantity: z.number(),
  lowStock: z.boolean(),
  receivedQuantity: z.number().min(0),
  status: z.enum(['ordered', 'received']),
});
export type ReceiveItemResult = z.infer<typeof receiveItemResultSchema>;

// Events ------------------------------------------------------------------------------------------

/** Deterministic event IDs (D-125, design note §13): a retried transaction can't write two. */
export const restockEventId = {
  created: (rid: string) => `request_created_${rid}`,
  followUp: (rid: string, n: number) => `request_follow_up_${rid}_${String(n)}`,
  rejected: (rid: string) => `request_rejected_${rid}`,
  cancelled: (rid: string) => `request_cancelled_${rid}`,
  ordered: (rid: string) => `request_ordered_${rid}`,
  /** One per change: the request's version after it. */
  etaChanged: (rid: string, version: number) => `request_eta_${rid}_${String(version)}`,
  /** One per delivery (or close without stock): the request's version after it. */
  received: (rid: string, version: number) => `request_received_${rid}_${String(version)}`,
} as const;
