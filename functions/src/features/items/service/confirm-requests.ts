import { createHash } from 'node:crypto';

import {
  audienceKeysOf,
  audienceNamesSnapshot,
  CONFIRM_DUE_DAYS,
  CONFIRM_REQUEST_MAX_ITEMS,
  CONFIRM_REQUEST_MAX_OPEN,
  confirmRequestDocSchema,
  confirmRequestedEventId,
  confirmRequestItemDocSchema,
  itemDocSchema,
  memberDocSchema,
  systemClock,
  type CancelConfirmRequestResult,
  type cancelConfirmRequestInputSchema,
  type Clock,
  type ConfirmAudience,
  type ConfirmRequestDoc,
  type ItemDoc,
  type SendConfirmRequestResult,
  type sendConfirmRequestInputSchema,
} from '@pilotbin/shared';
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';
import { CONTENDED_MAX_ATTEMPTS } from '../../../core/transactions';
import { memberRef } from '../../members/repo/members-repo';
import {
  activeItemsIn,
  confirmRequestRef,
  openRequestCount,
  requestItemRef,
  requestItemsOf,
} from '../repo/confirm-repo';
import { createEvent } from '../repo/event-repo';
import { itemRef } from '../repo/item-repo';

/**
 * "Please confirm quantity" requests (D-093, D-109), slice 2: send, cancel, and the two hooks the
 * stock change and archiving call inside their own transactions. Sending and cancelling set or
 * clear only `pendingConfirm` and `confirmRequestId` on an item: never `updatedAt` or `version`,
 * so a request doesn't move items in "Recently updated" or conflict with an open edit form.
 */

type SendInput = z.output<typeof sendConfirmRequestInputSchema>;
type CancelInput = z.output<typeof cancelConfirmRequestInputSchema>;

export interface ConfirmDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: ConfirmDeps = { clock: systemClock, writeAudit };
const DAY_MS = 24 * 60 * 60 * 1000;

/** The item fields a request sets; removed together when it's answered, cancelled or archived. */
export const CLEAR_CONFIRM_FIELDS = {
  pendingConfirm: FieldValue.delete(),
  confirmRequestId: FieldValue.delete(),
} as const;

/** The request's ID: derived from the submission, so a retry finds the request it made. */
export function confirmRequestIdFor(context: CompanyContext, requestId: string): string {
  return deriveRequestDocId(context, 'confirm_request', requestId);
}

/** Lower case, as the event schema requires (the request ID is mixed case). */
function eventDedupeKey(confirmRequestId: string): string {
  const hex = createHash('sha256').update(confirmRequestId).digest('hex');
  return `confirm_requested_${hex.slice(0, 40)}`;
}

function parseRequest(data: unknown): ConfirmRequestDoc {
  const parsed = confirmRequestDocSchema.safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'confirm_request_unreadable');
  return parsed.data;
}

function parseItem(data: unknown): ItemDoc {
  const parsed = itemDocSchema.safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'item_unreadable');
  return parsed.data;
}

/**
 * The chosen people (D-111), read inside the transaction: each must be an active member of the
 * company, of any role; anyone else (removed, never a member, or another company's) is
 * MEMBER_NOT_FOUND, the same code for each, so it says nothing more. A malformed member
 * document fails closed. Returns their names, in the order chosen, for the audit snapshot.
 */
async function readAudience(
  tx: Transaction,
  context: CompanyContext,
  audience: ConfirmAudience,
): Promise<string[]> {
  if (audience.kind === 'everyone') return [];
  const snapshots = await tx.getAll(...audience.uids.map((uid) => memberRef(context, uid)));
  return snapshots.map((snapshot) => {
    if (!snapshot.exists) throw new AppError('MEMBER_NOT_FOUND');
    const parsed = memberDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'member_unreadable');
    if (parsed.data.status !== 'active') throw new AppError('MEMBER_NOT_FOUND');
    return parsed.data.displayName;
  });
}

/** The items a send asks about: active ones, read inside the transaction. */
async function readScope(
  tx: Transaction,
  context: CompanyContext,
  scope: SendInput['scope'],
): Promise<Array<{ id: string; item: ItemDoc }>> {
  if (scope.kind === 'items') {
    const snapshots = await tx.getAll(...scope.itemIds.map((id) => itemRef(context, id)));
    return snapshots.map((snapshot) => {
      if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
      const item = parseItem(snapshot.data());
      if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
      return { id: snapshot.id, item };
    });
  }
  const collection = scope.kind === 'category' ? 'categories' : 'locations';
  const entry = await tx.get(companyCollection(context, collection).doc(scope.id));
  if (!entry.exists) throw new AppError('ENTRY_NOT_FOUND');
  const field = scope.kind === 'category' ? 'categoryId' : 'locationId';
  const found = await tx.get(
    activeItemsIn(context, field, scope.id, CONFIRM_REQUEST_MAX_ITEMS + 1),
  );
  // More than 200 active items in it: refused before anything is written (D-109).
  if (found.size > CONFIRM_REQUEST_MAX_ITEMS) throw new AppError('CONFIRM_TOO_MANY_ITEMS');
  return found.docs.map((snapshot) => ({ id: snapshot.id, item: parseItem(snapshot.data()) }));
}

/**
 * sendConfirmRequest: managers only (`request_confirmations`), class `write` (a read-only or
 * blocked company can't). One transaction: the audience (D-111: everyone, or 1–20 active
 * members), the 100-open cap (a `count()`, D-110), the items (chosen, or a category's
 * or location's active items, at most 200), skipping those already in an open request (one open
 * request per item, D-093), then the request, one `requestItems` document per item, the two
 * fields on each item, the audit entry (never the message) and the one event. A retry returns
 * the request it made (its `skipped` is then 0: not stored). When every item was skipped, nothing
 * is written and no request is made.
 */
export async function sendConfirmRequest(
  context: CompanyContext,
  input: SendInput,
  deps: ConfirmDeps = defaultDeps,
): Promise<SendConfirmRequestResult> {
  const id = confirmRequestIdFor(context, input.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverifyInTransaction(tx, context);
      await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);

      const earlier = await tx.get(confirmRequestRef(context, id));
      if (earlier.exists) {
        const request = parseRequest(earlier.data());
        return { confirmRequestId: id, created: false, itemCount: request.itemCount, skipped: 0 };
      }

      const names = await readAudience(tx, context, input.audience);

      const open = (await tx.get(openRequestCount(context))).data().count;
      if (open >= CONFIRM_REQUEST_MAX_OPEN) throw new AppError('CONFIRM_LIMIT_REACHED');

      const candidates = await readScope(tx, context, input.scope);
      const fresh = candidates.filter(({ item }) => item.pendingConfirm !== true);
      const skipped = candidates.length - fresh.length;
      if (fresh.length === 0) {
        return { confirmRequestId: null, created: false, itemCount: 0, skipped };
      }

      const nowDate = deps.clock.now();
      const now = Timestamp.fromDate(nowDate);
      const dueDays = input.dueDays ?? CONFIRM_DUE_DAYS.default;
      const dueAt = Timestamp.fromMillis(nowDate.getTime() + dueDays * DAY_MS);
      const name = (context.displayName ?? '').slice(0, 80);
      tx.create(
        confirmRequestRef(context, id),
        confirmRequestDocSchema.parse({
          message: input.message,
          scope:
            input.scope.kind === 'items'
              ? { kind: 'items' }
              : { kind: input.scope.kind, id: input.scope.id },
          itemCount: fresh.length,
          remaining: fresh.length,
          status: 'open',
          dueAt,
          createdBy: context.uid,
          createdByName: name,
          createdAt: now,
          updatedAt: now,
          audience: input.audience,
          audienceKeys: audienceKeysOf(input.audience),
          confirmRequestId: id,
        }),
      );
      for (const { id: itemId, item } of fresh) {
        tx.create(
          requestItemRef(context, id, itemId),
          confirmRequestItemDocSchema.parse({
            itemName: item.name,
            unit: item.unit,
            status: 'open',
          }),
        );
        // Only these two fields: never updatedAt or version.
        tx.update(itemRef(context, itemId), { pendingConfirm: true, confirmRequestId: id });
      }
      deps.writeAudit(tx, context, {
        action: 'confirm_request.created',
        summary: 'Asked the team to confirm quantities',
        targetType: 'confirm_request',
        targetId: id,
        metadata: {
          itemCount: fresh.length,
          skipped,
          scope: input.scope.kind,
          dueDays,
          // D-111: who was asked. Managers alone read audit entries (Activity), so names are
          // fine here; never on the request, which the people asked can read.
          audience: input.audience.kind,
          ...(input.audience.kind === 'people'
            ? { audienceCount: names.length, audienceNames: audienceNamesSnapshot(names) }
            : {}),
        },
        requestId: input.requestId,
      });
      createEvent(tx, context, confirmRequestedEventId(id), {
        type: 'stock.confirm_requested',
        dedupeKey: eventDedupeKey(id),
        payload: { confirmRequestId: id, itemCount: fresh.length, dueAtMs: dueAt.toMillis() },
        audience: input.audience,
        createdAt: now,
        processing: 'pending',
      });
      return { confirmRequestId: id, created: true, itemCount: fresh.length, skipped };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

/**
 * cancelConfirmRequest: managers only, class `write`. Clears the two fields on every item still
 * open in it (never `updatedAt` or `version`) and marks it cancelled with who and when; its
 * request items keep their state (open ones stay unanswered). Cancelling one that is no longer
 * open (done, or cancelled already) changes nothing.
 */
export async function cancelConfirmRequest(
  context: CompanyContext,
  input: CancelInput,
  deps: ConfirmDeps = defaultDeps,
): Promise<CancelConfirmRequestResult> {
  const id = input.confirmRequestId;
  return db().runTransaction(
    async (tx) => {
      await reverifyInTransaction(tx, context);
      await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);

      const snapshot = await tx.get(confirmRequestRef(context, id));
      if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
      const request = parseRequest(snapshot.data());
      if (request.status !== 'open') return { changed: false };

      const stillOpen = await tx.get(requestItemsOf(context, id).where('status', '==', 'open'));
      const items = stillOpen.empty
        ? []
        : await tx.getAll(...stillOpen.docs.map((d) => itemRef(context, d.id)));

      const now = Timestamp.fromDate(deps.clock.now());
      const cancelled = {
        status: 'cancelled' as const,
        cancelledBy: context.uid,
        cancelledByName: (context.displayName ?? '').slice(0, 80),
        cancelledAt: now,
        updatedAt: now,
      };
      confirmRequestDocSchema.parse({ ...request, ...cancelled });
      tx.update(confirmRequestRef(context, id), cancelled);
      for (const item of items) {
        // Only an item that still points here (an answer or an archive cleared the others).
        if (item.exists && item.get('confirmRequestId') === id) {
          tx.update(item.ref, CLEAR_CONFIRM_FIELDS);
        }
      }
      deps.writeAudit(tx, context, {
        action: 'confirm_request.cancelled',
        summary: 'Cancelled a request to confirm quantities',
        targetType: 'confirm_request',
        targetId: id,
        metadata: { itemCount: request.itemCount, remaining: request.remaining },
        requestId: input.requestId,
      });
      return { changed: true };
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
}

// The hooks ----------------------------------------------------------------------------------------

/**
 * An item's open request, read inside a stock change or an archive (before its writes). Null
 * when the item isn't in one. `open` is false when the pointer is broken: the request is missing,
 * unreadable or no longer open, or its request item isn't open. That shouldn't happen (every way a
 * request closes clears its items' fields), but **a broken request never blocks a stock change**:
 * nothing here throws, the caller saves the change as an ordinary one and clears the item's two
 * fields, and the request is left as it is. Logged as one count-only warning (no IDs).
 */
export interface ItemRequest {
  confirmRequestId: string;
  request: ConfirmRequestDoc | null;
  open: boolean;
}

/** The warning for a broken pointer: a fixed message and a count, nothing that names anything. */
export const STALE_POINTER_WARNING = 'Confirm request pointer was not open; item fields cleared';

export async function readItemRequest(
  tx: Transaction,
  context: CompanyContext,
  itemId: string,
  item: ItemDoc,
): Promise<ItemRequest | null> {
  const id = item.confirmRequestId;
  if (id === undefined) return null;
  const [requestSnapshot, requestItemSnapshot] = await tx.getAll(
    confirmRequestRef(context, id),
    requestItemRef(context, id, itemId),
  );
  const parsedRequest =
    requestSnapshot?.exists === true
      ? confirmRequestDocSchema.safeParse(requestSnapshot.data())
      : null;
  const request = parsedRequest?.success === true ? parsedRequest.data : null;
  const requestItem =
    requestItemSnapshot?.exists === true
      ? confirmRequestItemDocSchema.safeParse(requestItemSnapshot.data())
      : null;
  const open =
    request?.status === 'open' &&
    requestItem?.success === true &&
    requestItem.data.status === 'open';
  if (!open) logger.warn(STALE_POINTER_WARNING, { staleConfirmPointers: 1 });
  return { confirmRequestId: id, request, open };
}

/** One fewer item open: the request is done when none remains (D-093). */
function countDown(
  tx: Transaction,
  context: CompanyContext,
  found: ItemRequest,
  now: Timestamp,
): void {
  if (found.request === null) return;
  const remaining = found.request.remaining - 1;
  tx.update(confirmRequestRef(context, found.confirmRequestId), {
    remaining,
    updatedAt: now,
    ...(remaining === 0 ? { status: 'done', doneAt: now } : {}),
  });
}

/**
 * The answer (in adjustStock's transaction): the item's request item becomes answered, with who,
 * when, the movement and the quantity after it (snapshots, so nobody reads members or movements),
 * and the request counts down. First save wins: the item's fields are cleared in the same
 * transaction, so a later save is an ordinary change.
 */
export function writeAnswer(
  tx: Transaction,
  context: CompanyContext,
  found: ItemRequest,
  answer: { itemId: string; movementId: string; quantity: number; now: Timestamp },
): void {
  if (!found.open) return;
  tx.update(requestItemRef(context, found.confirmRequestId, answer.itemId), {
    status: 'answered',
    movementId: answer.movementId,
    answeredBy: context.uid,
    answeredByName: (context.displayName ?? '').slice(0, 80),
    answeredAt: answer.now,
    answeredQuantity: answer.quantity,
  });
  countDown(tx, context, found, answer.now);
}

/** Archiving (in archiveItem's transaction): the item is archived in its request (D-093). */
export function writeArchived(
  tx: Transaction,
  context: CompanyContext,
  found: ItemRequest,
  itemId: string,
  now: Timestamp,
): void {
  if (!found.open) return;
  tx.update(requestItemRef(context, found.confirmRequestId, itemId), { status: 'archived' });
  countDown(tx, context, found, now);
}
