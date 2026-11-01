import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { chipsFor, historyPlan, type SourcePlan } from './history-sources';

/**
 * Every History query shape (D-100) has its composite index, and the file has no History index
 * no shape uses. The index for a plan: its equality and `in` fields in plan order, then
 * `createdAt` descending (a date range is a range on that same field, so it needs no other).
 */
interface Index {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order: string }>;
}
const file = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../../firebase/firestore.indexes.json'), 'utf8'),
) as { indexes: Index[] };
const key = (index: Index) => JSON.stringify(index);

function required(plan: SourcePlan): Index {
  return {
    collectionGroup: plan.source === 'audit' ? 'auditLog' : 'stockMovements',
    queryScope: 'COLLECTION',
    fields: [
      ...plan.filters
        .filter(([, op]) => op === '==' || op === 'in')
        .map(([fieldPath]) => ({ fieldPath, order: 'ASCENDING' })),
      { fieldPath: 'createdAt', order: 'DESCENDING' },
    ],
  };
}

const needed = new Map<string, string>();
for (const isManager of [true, false]) {
  for (const chip of chipsFor(isManager)) {
    for (const mine of [null, 'uid']) {
      for (const range of [null, { from: 0, to: 1 }]) {
        for (const plan of historyPlan('item', isManager, {
          chip: chip,
          mine,
          range,
        })) {
          needed.set(key(required(plan)), `${chip}${mine === null ? '' : '+mine'}`);
        }
      }
    }
  }
}

/** Movement and audit indexes that belong to other queries. */
const OTHER = [
  // The integrity sum (D-092).
  '{"collectionGroup":"stockMovements","queryScope":"COLLECTION","fields":[{"fieldPath":"itemId","order":"ASCENDING"},{"fieldPath":"delta","order":"ASCENDING"}]}',
  // The usage sums (D-101): every summed field is in the index (the pilotbin-dev probe).
  '{"collectionGroup":"stockMovements","queryScope":"COLLECTION","fields":[{"fieldPath":"itemId","order":"ASCENDING"},{"fieldPath":"usage.at","order":"ASCENDING"},{"fieldPath":"usage.countedHigher","order":"ASCENDING"},{"fieldPath":"usage.countedLower","order":"ASCENDING"},{"fieldPath":"usage.received","order":"ASCENDING"},{"fieldPath":"usage.used","order":"ASCENDING"}]}',
];

describe('History indexes (D-100)', () => {
  it('every filter shape has its index', () => {
    const present = new Set(file.indexes.map(key));
    expect([...needed.keys()].filter((index) => !present.has(index))).toEqual([]);
  });

  it('no movement or audit index that no History shape (or another owner) uses', () => {
    const extra = file.indexes
      .filter((i) => i.collectionGroup === 'stockMovements' || i.collectionGroup === 'auditLog')
      .map(key)
      .filter((index) => !needed.has(index) && !OTHER.includes(index));
    expect(extra).toEqual([]);
  });

  it('8 History indexes: the 2 from D-083 and 6 new', () => {
    expect(needed.size).toBe(8);
  });
});

describe("History's restock steps (D-137)", () => {
  it("the item's reports, newest first, have their one index; a report's steps need none", () => {
    const present = new Set(file.indexes.map(key));
    expect(
      present.has(
        key({
          collectionGroup: 'purchaseRequests',
          queryScope: 'COLLECTION',
          fields: [
            { fieldPath: 'itemId', order: 'ASCENDING' },
            { fieldPath: 'createdAt', order: 'DESCENDING' },
          ],
        }),
      ),
    ).toBe(true);
  });
});
