import {
  stockMovementDocSchema,
  type MovementUsage,
  type StockMovementDoc,
} from '@pilotbin/shared';
import {
  FieldPath,
  Timestamp,
  type DocumentReference,
  type QueryDocumentSnapshot,
  type Transaction,
} from 'firebase-admin/firestore';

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

/** The movements of a period (D-173): from `fromMs` (null: the first) to before `beforeMs`. */
function periodQuery(context: CompanyContext, fromMs: number | null, beforeMs: number) {
  const all = companyCollection(context, 'stockMovements');
  const ranged = fromMs === null ? all : all.where('createdAt', '>=', Timestamp.fromMillis(fromMs));
  return ranged.where('createdAt', '<', Timestamp.fromMillis(beforeMs));
}

/** How many stock changes a period holds: one aggregation (a read per 1,000), never the changes. */
export async function countPeriodMovements(
  context: CompanyContext,
  fromMs: number | null,
  beforeMs: number,
): Promise<number> {
  const snapshot = await periodQuery(context, fromMs, beforeMs).count().get();
  return snapshot.data().count;
}

/**
 * A period's movements, oldest first, a page at a time (the createdAt single-field index; no
 * composite index). Each is parsed; a malformed one fails closed. Read outside a transaction: the
 * export is a snapshot of immutable documents up to `beforeMs`.
 */
export async function* readPeriodMovements(
  context: CompanyContext,
  fromMs: number | null,
  beforeMs: number,
  pageSize: number,
): AsyncGenerator<Array<StockMovementDoc & { id: string }>> {
  let query = periodQuery(context, fromMs, beforeMs)
    .orderBy('createdAt')
    .orderBy(FieldPath.documentId())
    .limit(pageSize);
  for (;;) {
    const snapshot = await query.get();
    if (snapshot.empty) return;
    yield snapshot.docs.map((doc) => {
      const parsed = stockMovementDocSchema.safeParse(doc.data());
      if (!parsed.success) throw new AppError('INTERNAL', 'movement_unreadable');
      return { ...parsed.data, id: doc.id };
    });
    if (snapshot.size < pageSize) return;
    const last = snapshot.docs[snapshot.docs.length - 1];
    if (last === undefined) return;
    query = query.startAfter(last);
  }
}

/**
 * Every movement of one item, read-only, for re-planning its usage analytics (D-195): the
 * backfill command (a company it found itself) and updateItem (the caller's company).
 * `company` is the company document.
 */
export async function itemMovementDocs(
  company: DocumentReference,
  itemId: string,
): Promise<QueryDocumentSnapshot[]> {
  return (await company.collection('stockMovements').where('itemId', '==', itemId).get()).docs;
}
