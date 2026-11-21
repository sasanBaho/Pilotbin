import { createHash } from 'node:crypto';

import {
  applyAdjustment,
  becomesLow,
  isLowStock,
  itemDocSchema,
  lowStockEventId,
  systemClock,
  type AdjustStockResult,
  type adjustStockInputSchema,
  type Clock,
  type Precision,
  usageOf,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { CONTENDED_MAX_ATTEMPTS } from '../../../core/transactions';
import { prepareLeaderboardPoint } from '../../leaderboard/repo/leaderboard-repo';
import { createEvent } from '../repo/event-repo';
import { CLEAR_CONFIRM_FIELDS, readItemRequest, writeAnswer } from './confirm-requests';
import { itemRef } from '../repo/item-repo';
import { createMovement, readMovement } from '../repo/movement-repo';
import { prepareUsageCosts, readCompanyInTransaction } from './usage-costs';

type Input = z.output<typeof adjustStockInputSchema>;

export interface StockDeps {
  clock: Clock;
}

const defaultDeps: StockDeps = { clock: systemClock };

/** adjustStock's attempts: the shared figure for contended transactions (D-083, D-090). */
export const ADJUST_MAX_ATTEMPTS = CONTENDED_MAX_ATTEMPTS;

/** `mv_` + 20 letters and digits from (company, user, requestId): a retry finds its movement. */
export function movementIdFor(context: CompanyContext, requestId: string): string {
  return `mv_${deriveRequestDocId(context, 'movement', requestId)}`;
}

/** The event's dedupe key, lower case as the schema requires (item IDs are mixed case). */
export function lowStockDedupeKey(itemId: string, movementId: string): string {
  const hex = createHash('sha256').update(`${itemId}|${movementId}`).digest('hex');
  return `low_stock_${hex.slice(0, 40)}`;
}

/**
 * adjustStock (FR-STK-01..07, D-007, D-083): one transaction that reads the item, applies the
 * change at the item's precision, writes `quantity`, `lowStock`, `updatedAt` and `updatedBy`
 * (never `version`: an open edit form stays valid), creates the movement, and, when the change
 * makes the item low, the one `item.low_stock` event. No audit entry: the movement is the record.
 * An optional note goes on the movement only (D-086): never into an event, an audit entry or a
 * log line.
 *
 * - A retry (same person, same requestId) returns the movement it made and writes nothing.
 * - A change applies to the quantity inside the transaction, so parallel changes never lose
 *   one. A count with `expectedQuantity` is refused (QUANTITY_CHANGED) if the quantity moved.
 * - Without "allow negative stock", a result below 0 that is also lower than before is
 *   NEGATIVE_STOCK_NOT_ALLOWED. Archived items: ITEM_ARCHIVED.
 * - **Answers a confirm request** (D-093, D-109): when the item is in an open request, this save
 *   is the answer, whatever it changes (a confirming count, another count, or a change). In this
 *   transaction: the movement records `confirm`, its usage also counts the difference as counted,
 *   the item's two request fields are removed, and the request item and request are updated.
 * - **Usage analytics (D-195):** what the change cost, at the item's unit cost now, and its
 *   item's month, in this transaction (`prepareUsageCosts`).
 * - **Leaderboard (D-201):** an employee's change is one point this month; a retry scores nothing.
 */
export async function adjustStock(
  context: CompanyContext,
  input: Input,
  deps: StockDeps = defaultDeps,
): Promise<AdjustStockResult> {
  const movementId = movementIdFor(context, input.requestId);
  return db().runTransaction(
    async (tx) => {
      await reverifyAccessInTransaction(tx, context, 'write', deps.clock);

      const itemSnapshot = await tx.get(itemRef(context, input.itemId));
      if (!itemSnapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
      const parsedItem = itemDocSchema.safeParse(itemSnapshot.data());
      if (!parsedItem.success) throw new AppError('INTERNAL', 'item_unreadable');
      const item = parsedItem.data;

      const earlier = await readMovement(tx, context, movementId);
      if (earlier !== null) {
        // The same submission again: report what it did, change nothing.
        if (earlier.itemId !== input.itemId) throw new AppError('INVALID_INPUT');
        return {
          movementId,
          applied: false,
          previousQuantity: earlier.previousQuantity,
          newQuantity: earlier.newQuantity,
          delta: earlier.delta,
          quantity: item.quantity,
          lowStock: item.lowStock,
        };
      }

      if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
      const company = await readCompanyInTransaction(tx, context);
      const allowNegative = company.settings.allowNegativeStock;
      if (
        input.mode === 'set' &&
        input.expectedQuantity !== undefined &&
        input.expectedQuantity !== item.quantity
      ) {
        throw new AppError('QUANTITY_CHANGED');
      }
      const outcome = applyAdjustment(
        item.quantity,
        input.mode === 'delta'
          ? { mode: 'delta', delta: input.delta ?? 0 }
          : { mode: 'set', quantity: input.quantity ?? 0 },
        item.precision as Precision,
        allowNegative,
      );
      if (!outcome.ok) {
        throw new AppError(
          outcome.reason === 'negative' ? 'NEGATIVE_STOCK_NOT_ALLOWED' : 'INVALID_INPUT',
          `adjust_${outcome.reason}`,
        );
      }

      // The item's open confirm request, if any (read before any write).
      const request = await readItemRequest(tx, context, input.itemId, item);
      const confirm = request?.open === true ? { requestId: request.confirmRequestId } : undefined;

      const now = Timestamp.fromDate(deps.clock.now());
      const usage = usageOf({ delta: outcome.delta, source: { type: 'manual' }, confirm }, now);
      // The last reads: the item's cost and month (D-195).
      const writeUsageCosts = await prepareUsageCosts(tx, context, {
        movementId,
        itemId: input.itemId,
        unit: item.unit,
        precision: item.precision as Precision,
        usage,
        pricing: { kind: 'current' },
        company,
        now,
      });
      // An employee's point on the monthly leaderboard (D-201): every saved change scores one.
      const writePoint = await prepareLeaderboardPoint(tx, context, {
        timeZone: company.timezone,
        now,
      });
      const lowStock = isLowStock(outcome.newQuantity, item.minQuantity);
      tx.update(itemRef(context, input.itemId), {
        quantity: outcome.newQuantity,
        lowStock,
        updatedAt: now,
        updatedBy: context.uid,
        // Usage is stored from this movement on (D-101).
        ...(item.usageFrom === undefined ? { usageFrom: now } : {}),
        // Answered (or a stale pointer): the item leaves the request (D-093).
        ...(request === null ? {} : CLEAR_CONFIRM_FIELDS),
      });
      createMovement(tx, context, movementId, {
        itemId: input.itemId,
        itemName: item.name,
        unit: item.unit,
        previousQuantity: item.quantity,
        newQuantity: outcome.newQuantity,
        delta: outcome.delta,
        source: { type: 'manual' },
        mode: input.mode,
        performedBy: context.uid,
        performedByName: (context.displayName ?? '').slice(0, 80),
        requestId: input.requestId,
        ...(input.note === undefined ? {} : { note: input.note }),
        ...(confirm === undefined ? {} : { confirm }),
        usage,
        createdAt: now,
      });
      writeUsageCosts?.(tx);
      writePoint?.(tx);
      if (request !== null) {
        writeAnswer(tx, context, request, {
          itemId: input.itemId,
          movementId,
          quantity: outcome.newQuantity,
          now,
        });
      }
      if (becomesLow(item.quantity, outcome.newQuantity, item.minQuantity)) {
        createEvent(tx, context, lowStockEventId(input.itemId, movementId), {
          type: 'item.low_stock',
          dedupeKey: lowStockDedupeKey(input.itemId, movementId),
          payload: {
            itemId: input.itemId,
            itemName: item.name,
            unit: item.unit,
            quantity: outcome.newQuantity,
            minQuantity: item.minQuantity,
            movementId,
          },
          createdAt: now,
          processing: 'pending',
        });
      }
      return {
        movementId,
        applied: true,
        previousQuantity: item.quantity,
        newQuantity: outcome.newQuantity,
        delta: outcome.delta,
        quantity: outcome.newQuantity,
        lowStock,
      };
    },
    { maxAttempts: ADJUST_MAX_ATTEMPTS },
  );
}
