import { z } from 'zod';

import { requestIdSchema, timestampSchema, uidSchema, unitLabelSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { companyIdSchema } from './ids';
import { autoIdSchema } from './inventory';

/**
 * "Please confirm quantity" requests (D-093, D-109): a manager asks every active member to
 * check the stock of some items. Server-written only; members read them (Security Rules).
 */

/** The owner's numbers (D-109): per request, open per company, and the due date in days. */
export const CONFIRM_REQUEST_MAX_ITEMS = 200;
export const CONFIRM_REQUEST_MAX_OPEN = 20;
export const CONFIRM_DUE_DAYS = { default: 7, min: 1, max: 30 } as const;

/** The manager's message: plain single-line text, 1–300 characters (the note's rules, D-086). */
export const CONFIRM_MESSAGE_MAX = 300;
export const confirmMessageSchema = boundedTextSchema(1, CONFIRM_MESSAGE_MAX);

export const CONFIRM_REQUEST_STATUSES = ['open', 'done', 'cancelled'] as const;
export type ConfirmRequestStatus = (typeof CONFIRM_REQUEST_STATUSES)[number];

export const CONFIRM_ITEM_STATUSES = ['open', 'answered', 'archived'] as const;
export type ConfirmItemStatus = (typeof CONFIRM_ITEM_STATUSES)[number];

/**
 * What was asked about, as sent: chosen items (a single item's page, D-109; Select mode later),
 * or every active item of a category or a location at that moment (items added later are not
 * included, D-093).
 */
export const confirmScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('items') }),
  z.strictObject({ kind: z.literal('category'), id: autoIdSchema }),
  z.strictObject({ kind: z.literal('location'), id: autoIdSchema }),
]);
export type ConfirmScope = z.infer<typeof confirmScopeSchema>;

const itemCountSchema = z.number().int().min(0).max(CONFIRM_REQUEST_MAX_ITEMS);

/**
 * companies/{cid}/confirmRequests/{requestId} — DATABASE_SCHEMA §3.27. `remaining` counts the
 * items still open; `done` when it reaches 0 (every item answered or archived), `cancelled` by a
 * manager. No auto-close: past `dueAt` the app shows it as Overdue (D-093). The audit entry never
 * holds the message.
 */
export const confirmRequestDocSchema = z
  .strictObject({
    message: confirmMessageSchema,
    scope: confirmScopeSchema,
    itemCount: itemCountSchema.min(1),
    remaining: itemCountSchema,
    status: z.enum(CONFIRM_REQUEST_STATUSES),
    dueAt: timestampSchema,
    createdBy: uidSchema,
    /** A snapshot, so nobody needs the member list to show it (D-096). */
    createdByName: z.string().max(80),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    doneAt: timestampSchema.optional(),
    cancelledBy: uidSchema.optional(),
    cancelledByName: z.string().max(80).optional(),
    cancelledAt: timestampSchema.optional(),
  })
  .refine((r) => r.remaining <= r.itemCount, {
    error: 'remaining cannot exceed itemCount.',
  })
  .refine((r) => (r.status === 'open' ? r.remaining > 0 : true), {
    error: 'An open request has items left.',
  })
  .refine((r) => (r.status === 'done') === (r.doneAt !== undefined), {
    error: 'Only a done request has doneAt, and it always has it.',
  })
  .refine((r) => r.status !== 'done' || r.remaining === 0, {
    error: 'A done request has nothing left.',
  })
  .refine(
    (r) =>
      (r.status === 'cancelled') ===
      (r.cancelledBy !== undefined &&
        r.cancelledByName !== undefined &&
        r.cancelledAt !== undefined),
    { error: 'A cancelled request names who cancelled it and when; no other has those.' },
  );
export type ConfirmRequestDoc = z.infer<typeof confirmRequestDocSchema>;

/**
 * companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId} — one per item asked about. The
 * answer's fields are snapshots (who, when, the quantity confirmed or counted), so the Requests
 * view reads neither members nor movements; `movementId` points to the answer's movement.
 */
export const confirmRequestItemDocSchema = z
  .strictObject({
    itemName: z.string().min(1).max(120),
    unit: unitLabelSchema,
    status: z.enum(CONFIRM_ITEM_STATUSES),
    movementId: z.string().min(1).max(128).optional(),
    answeredBy: uidSchema.optional(),
    answeredByName: z.string().max(80).optional(),
    answeredAt: timestampSchema.optional(),
    /** The quantity after the answer: the one confirmed, or the one counted. */
    answeredQuantity: z.number().optional(),
  })
  .refine(
    (i) => {
      const answer = [
        i.movementId,
        i.answeredBy,
        i.answeredByName,
        i.answeredAt,
        i.answeredQuantity,
      ];
      return i.status === 'answered'
        ? answer.every((field) => field !== undefined)
        : answer.every((field) => field === undefined);
    },
    { error: 'An answered item has the whole answer; an open or archived one has none of it.' },
  );
export type ConfirmRequestItemDoc = z.infer<typeof confirmRequestItemDocSchema>;

// Callables (slice 2) ----------------------------------------------------------------------------

/**
 * sendConfirmRequest (D-093, D-109): managers only, in a company that may write. What to ask about
 * is chosen items (a single item's page today; at most 200, no repeats), or every active item of a
 * category or a location when sent. `dueDays` defaults to 7 (1–30). One request ID per submission:
 * a retry returns the request it made.
 */
export const sendConfirmScopeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('items'),
    itemIds: z
      .array(autoIdSchema)
      .min(1)
      .max(CONFIRM_REQUEST_MAX_ITEMS)
      .refine((ids) => new Set(ids).size === ids.length, { error: 'An item is listed twice.' }),
  }),
  z.strictObject({ kind: z.literal('category'), id: autoIdSchema }),
  z.strictObject({ kind: z.literal('location'), id: autoIdSchema }),
]);

export const sendConfirmRequestInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  scope: sendConfirmScopeSchema,
  message: confirmMessageSchema,
  dueDays: z.number().int().min(CONFIRM_DUE_DAYS.min).max(CONFIRM_DUE_DAYS.max).optional(),
});
export type SendConfirmRequestInput = z.input<typeof sendConfirmRequestInputSchema>;

/**
 * What was sent. Items already in an open request are skipped and counted (D-093: "3 items are
 * already waiting for confirmation"); when every item was skipped, no request is made
 * (`confirmRequestId: null`). `created: false` on a retry of the same submission.
 */
export const sendConfirmRequestResultSchema = z.strictObject({
  confirmRequestId: autoIdSchema.nullable(),
  created: z.boolean(),
  itemCount: z.number().int().min(0).max(CONFIRM_REQUEST_MAX_ITEMS),
  skipped: z.number().int().min(0).max(CONFIRM_REQUEST_MAX_ITEMS),
});
export type SendConfirmRequestResult = z.infer<typeof sendConfirmRequestResultSchema>;

/** cancelConfirmRequest (D-093): managers only. Cancelling one that isn't open changes nothing. */
export const cancelConfirmRequestInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  confirmRequestId: autoIdSchema,
});
export type CancelConfirmRequestInput = z.input<typeof cancelConfirmRequestInputSchema>;

export const cancelConfirmRequestResultSchema = z.strictObject({ changed: z.boolean() });
export type CancelConfirmRequestResult = z.infer<typeof cancelConfirmRequestResultSchema>;

/** The one `stock.confirm_requested` event of a request (Phase 9 turns it into notifications). */
export function confirmRequestedEventId(confirmRequestId: string): string {
  return `confirm_requested_${confirmRequestId}`;
}
