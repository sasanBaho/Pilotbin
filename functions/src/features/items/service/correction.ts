import {
  addQuantities,
  applyAdjustment,
  becomesLow,
  companyDocSchema,
  correctionMovementId,
  fitsPrecision,
  isLowStock,
  itemDocSchema,
  lowStockEventId,
  systemClock,
  type Clock,
  type correctMovementInputSchema,
  type CorrectMovementResult,
  type Precision,
  correctionUsageOf,
  noUsage,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { runContendedTransaction } from '../../../core/transactions';
import { createEvent } from '../repo/event-repo';
import { companyRef, itemRef } from '../repo/item-repo';
import { createMovement, readMovement } from '../repo/movement-repo';
import { lowStockDedupeKey } from './stock';

type Input = z.output<typeof correctMovementInputSchema>;

export interface CorrectionDeps {
  clock: Clock;
}

const defaultDeps: CorrectionDeps = { clock: systemClock };

/** Manual changes, counts and the initial movement can be corrected; nothing else (D-091). */
const CORRECTABLE = new Set(['manual', 'initial']);

async function readAllowNegative(tx: Transaction, context: CompanyContext): Promise<boolean> {
  const snapshot = await tx.get(companyRef(context));
  const parsed = companyDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
  return parsed.data.settings.allowNegativeStock;
}

/**
 * correctMovement (FR-STK-07, D-008, D-091): managers only. History is never rewritten: the
 * correction is a new movement, `corr_{movementId}` (so a movement has at most one, and a retry
 * finds it), with `source: { type: 'correction', refId }` and `correctsMovementId`. Its delta is
 * the intended change minus the recorded one, applied to the quantity now, under the same rules
 * as any change: the item active, negative stock, the one low-stock event. The note is
 * required, and stays on the movement (D-086). No audit entry: the movement is the record.
 */
export async function correctMovement(
  context: CompanyContext,
  input: Input,
  deps: CorrectionDeps = defaultDeps,
): Promise<CorrectMovementResult> {
  const correctionId = correctionMovementId(input.movementId);
  return runContendedTransaction(async (tx) => {
    await reverifyInTransaction(tx, context);
    await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);

    const original = await readMovement(tx, context, input.movementId);
    if (original === null) throw new AppError('ENTRY_NOT_FOUND');
    // A delivery is fixed with Update, not corrected (D-125): its order's totals stay true.
    if (original.source.type === 'delivery') throw new AppError('DELIVERY_NOT_CORRECTABLE');
    if (!CORRECTABLE.has(original.source.type)) throw new AppError('MOVEMENT_NOT_CORRECTABLE');

    const itemSnapshot = await tx.get(itemRef(context, original.itemId));
    if (!itemSnapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
    const parsedItem = itemDocSchema.safeParse(itemSnapshot.data());
    if (!parsedItem.success) throw new AppError('INTERNAL', 'item_unreadable');
    const item = parsedItem.data;

    const earlier = await readMovement(tx, context, correctionId);
    if (earlier !== null) {
      // The same submission again reports what it did; anyone else's is refused.
      if (earlier.requestId !== input.requestId || earlier.performedBy !== context.uid) {
        throw new AppError('ALREADY_CORRECTED');
      }
      return {
        movementId: correctionId,
        applied: false,
        previousQuantity: earlier.previousQuantity,
        newQuantity: earlier.newQuantity,
        delta: earlier.delta,
        quantity: item.quantity,
        lowStock: item.lowStock,
      };
    }

    if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
    const precision = item.precision as Precision;
    if (!fitsPrecision(input.intendedDelta, precision)) {
      throw new AppError('INVALID_INPUT', 'correction_precision');
    }
    const change = addQuantities(input.intendedDelta, -original.delta, precision);
    if (change === 0) throw new AppError('INVALID_INPUT', 'correction_changes_nothing');
    const outcome = applyAdjustment(
      item.quantity,
      { mode: 'delta', delta: change },
      precision,
      await readAllowNegative(tx, context),
    );
    if (!outcome.ok) {
      throw new AppError(
        outcome.reason === 'negative' ? 'NEGATIVE_STOCK_NOT_ALLOWED' : 'INVALID_INPUT',
        `correction_${outcome.reason}`,
      );
    }

    const now = Timestamp.fromDate(deps.clock.now());
    const lowStock = isLowStock(outcome.newQuantity, item.minQuantity);
    tx.update(itemRef(context, original.itemId), {
      quantity: outcome.newQuantity,
      lowStock,
      updatedAt: now,
      updatedBy: context.uid,
      ...(item.usageFrom === undefined ? { usageFrom: now } : {}),
    });
    createMovement(tx, context, correctionId, {
      itemId: original.itemId,
      itemName: item.name,
      unit: item.unit,
      previousQuantity: item.quantity,
      newQuantity: outcome.newQuantity,
      delta: outcome.delta,
      source: { type: 'correction', refId: input.movementId },
      correctsMovementId: input.movementId,
      performedBy: context.uid,
      performedByName: (context.displayName ?? '').slice(0, 80),
      requestId: input.requestId,
      note: input.note,
      // In the original's period; nothing when the original predates usage (D-101).
      usage: correctionUsageOf(original, input.intendedDelta, precision) ?? noUsage(now),
      createdAt: now,
    });
    if (becomesLow(item.quantity, outcome.newQuantity, item.minQuantity)) {
      createEvent(tx, context, lowStockEventId(original.itemId, correctionId), {
        type: 'item.low_stock',
        dedupeKey: lowStockDedupeKey(original.itemId, correctionId),
        payload: {
          itemId: original.itemId,
          itemName: item.name,
          unit: item.unit,
          quantity: outcome.newQuantity,
          minQuantity: item.minQuantity,
          movementId: correctionId,
        },
        createdAt: now,
        processing: 'pending',
      });
    }
    return {
      movementId: correctionId,
      applied: true,
      previousQuantity: item.quantity,
      newQuantity: outcome.newQuantity,
      delta: outcome.delta,
      quantity: outcome.newQuantity,
      lowStock,
    };
  });
}
