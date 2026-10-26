import {
  stockMovementDocSchema,
  type MovementUsage,
  type StockMovementDoc,
} from '@pilotbin/shared';
import type { Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';

/**
 * The only module that touches stockMovements (ESLint enforces it, D-075). Movements are
 * immutable (D-008): they are created with `tx.create`, which fails if the ID exists, and there
 * is no update or delete here or anywhere else. Every new movement carries its usage amounts, all
 * four (D-101): the usage index holds only documents that have every field.
 */
export function createMovement(
  tx: Transaction,
  context: CompanyContext,
  id: string,
  movement: StockMovementDoc & { usage: MovementUsage },
): void {
  const parsed = stockMovementDocSchema.safeParse(movement);
  if (!parsed.success) throw new AppError('INTERNAL', 'movement_invalid');
  if (parsed.data.usage === undefined) throw new AppError('INTERNAL', 'movement_without_usage');
  tx.create(companyCollection(context, 'stockMovements').doc(id), parsed.data);
}

/**
 * An item's movements, at most `max` (the unit-change check reads two, FR-INV-09). Each is
 * parsed; a malformed one fails closed.
 */
export async function readItemMovements(
  tx: Transaction,
  context: CompanyContext,
  itemId: string,
  max: number,
): Promise<StockMovementDoc[]> {
  const snapshot = await tx.get(
    companyCollection(context, 'stockMovements').where('itemId', '==', itemId).limit(max),
  );
  return snapshot.docs.map((doc) => {
    const parsed = stockMovementDocSchema.safeParse(doc.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'movement_unreadable');
    return parsed.data;
  });
}

/** One movement by ID, parsed, or null if there is none: a retried adjustment finds its own. */
export async function readMovement(
  tx: Transaction,
  context: CompanyContext,
  id: string,
): Promise<StockMovementDoc | null> {
  const snapshot = await tx.get(companyCollection(context, 'stockMovements').doc(id));
  if (!snapshot.exists) return null;
  const parsed = stockMovementDocSchema.safeParse(snapshot.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'movement_unreadable');
  return parsed.data;
}
