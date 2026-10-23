import type { CompanyId } from '@pilotbin/shared';
import { AggregateField, FieldPath, Timestamp, type Query } from 'firebase-admin/firestore';

import { jobCompanyCollection, jobCompanyIds } from '../../../core/repo';
import type { CheckedItem, IntegrityStore } from '../service/integrity-check';
import type { IdRange } from '../service/rotation';

/**
 * The integrity check's reads (D-092), with the Admin SDK. Read-only: nothing here writes.
 * - Changed items: `updatedAt >= since` (the automatic single-field index).
 * - Rotation: a document-ID range (no index, no field).
 * - The movement sum: `stockMovements where itemId == X`, sum of `delta`, an aggregation served
 *   by the composite index (itemId ↑, delta ↑); Firestore bills one read per 1,000 movements.
 */
function toChecked(id: string, data: Record<string, unknown> | undefined): CheckedItem {
  const quantity = data?.['quantity'];
  const precision = data?.['precision'];
  if (typeof quantity !== 'number' || typeof precision !== 'number') {
    throw new Error('item_unreadable');
  }
  return { id, quantity, precision };
}

async function items(query: Query): Promise<CheckedItem[]> {
  const snapshot = await query.select('quantity', 'precision').get();
  return snapshot.docs.map((d) => toChecked(d.id, d.data()));
}

export const firestoreIntegrityStore: IntegrityStore = {
  companies: jobCompanyIds,

  changedItems: (companyId, since) =>
    items(
      jobCompanyCollection(companyId, 'items').where('updatedAt', '>=', Timestamp.fromDate(since)),
    ),

  itemsInRange: (companyId, range: IdRange) => {
    let query: Query = jobCompanyCollection(companyId, 'items');
    if (range.from !== null) query = query.where(FieldPath.documentId(), '>=', range.from);
    if (range.to !== null) query = query.where(FieldPath.documentId(), '<', range.to);
    return items(query);
  },

  item: async (companyId: CompanyId, itemId: string) => {
    const snapshot = await jobCompanyCollection(companyId, 'items').doc(itemId).get();
    return snapshot.exists ? toChecked(itemId, snapshot.data()) : null;
  },

  movementSum: async (companyId: CompanyId, itemId: string) => {
    const snapshot = await jobCompanyCollection(companyId, 'stockMovements')
      .where('itemId', '==', itemId)
      .aggregate({ total: AggregateField.sum('delta') })
      .get();
    const total: unknown = snapshot.data().total;
    return typeof total === 'number' ? total : 0;
  },
};
