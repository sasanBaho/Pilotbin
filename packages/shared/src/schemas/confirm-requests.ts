import { z } from 'zod';

import { requestIdSchema, timestampSchema, uidSchema, unitLabelSchema } from './common';
import { boundedTextSchema } from './company-profile';
import { companyIdSchema } from './ids';
import { autoIdSchema } from './inventory';

/**
 * "Please confirm quantity" requests (D-093, D-109): a manager asks every active member to
 * check the stock of some items. Server-written only; members read them (Security Rules).
 */

/**
 * The owner's numbers (D-109): per request, open per company (100 since D-110, when a request
 * could be sent from a single item's row), and the due date in days.
 */
export const CONFIRM_REQUEST_MAX_ITEMS = 200;
export const CONFIRM_REQUEST_MAX_OPEN = 100;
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

// The audience (D-111) --------------------------------------------------------------------------

/** At most this many chosen people per request (D-111). */
export const CONFIRM_AUDIENCE_MAX = 20;
/** The key of "everyone" in `audienceKeys`; never a uid (a chosen uid may not equal it). */
export const AUDIENCE_EVERYONE = 'everyone';

/**
 * Who is asked (D-111): everyone in the company, or chosen active members (any role), 1–20, no
 * repeats. Only on the request: items never carry it, since every member reads items (owner).
 */
export const confirmAudienceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('everyone') }),
  z.strictObject({
    kind: z.literal('people'),
    uids: z
      .array(uidSchema.refine((uid) => uid !== AUDIENCE_EVERYONE, { error: 'Not a uid.' }))
      .min(1)
      .max(CONFIRM_AUDIENCE_MAX)
      .refine((uids) => new Set(uids).size === uids.length, { error: 'A person is listed twice.' }),
  }),
]);
export type ConfirmAudience = z.infer<typeof confirmAudienceSchema>;

/**
 * The array Security Rules and queries match on: ['everyone'], or the chosen uids. Rules can
 * prove `key in audienceKeys` from an `array-contains key` query, so a member asks twice (for
 * 'everyone' and for their uid) and sees exactly the requests meant for them.
 */
export function audienceKeysOf(audience: ConfirmAudience): string[] {
  return audience.kind === 'everyone' ? [AUDIENCE_EVERYONE] : [...audience.uids];
}

/** The longest names snapshot an audit entry keeps (D-111; the metadata string limit). */
export const AUDIENCE_NAMES_MAX = 500;

/**
 * The chosen people's names for the audit entry (D-111): "Bob Employee, Erin Lee", in the order
 * chosen; when they don't all fit in 500 characters, as many as fit and "+N" for the rest. A
 * snapshot: renaming someone later doesn't change it. Managers only read it (Activity).
 */
export function audienceNamesSnapshot(names: readonly string[]): string {
  const all = names.join(', ');
  if (all.length <= AUDIENCE_NAMES_MAX) return all;
  let shown = 0;
  let text = '';
  for (const name of names) {
    const next = shown === 0 ? name : `${text}, ${name}`;
    const rest = names.length - shown - 1;
    if (`${next} +${String(rest)}`.length > AUDIENCE_NAMES_MAX) break;
    text = next;
    shown += 1;
  }
  return `${text}${shown === 0 ? '' : ' '}+${String(names.length - shown)}`;
}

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
    /**
     * Who is asked, and its keys (D-111). Both or neither: requests made before D-111 have
     * neither, and show to managers as "Everyone" (owner); members can't read those (rules).
     */
    audience: confirmAudienceSchema.optional(),
    audienceKeys: z.array(z.string()).optional(),
    /**
     * Its own ID, as a field (D-111): the item page finds its request with
     * `confirmRequestId == id` and the member's audience key. Filtered by document ID instead,
     * Security Rules judge the document itself and refuse a member it isn't for, where a field
     * filter returns nothing. Set with the audience; absent before D-111.
     */
    confirmRequestId: autoIdSchema.optional(),
  })
  .refine(
    (r) =>
      r.audience === undefined
        ? r.audienceKeys === undefined && r.confirmRequestId === undefined
        : r.confirmRequestId !== undefined &&
          JSON.stringify(r.audienceKeys) === JSON.stringify(audienceKeysOf(r.audience)),
    {
      error: 'audienceKeys must be the audience’s keys; both go with confirmRequestId (D-111).',
    },
  )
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
 * view reads no members; `movementId` points to the answer's movement, which it reads for what
 * the answer did and its note (D-121).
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
  /** Who is asked (D-111): everyone, or 1–20 active members of the company, any role. */
  audience: confirmAudienceSchema,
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
