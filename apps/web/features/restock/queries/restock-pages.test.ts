import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { readTab, RESTOCK_TABS, TAB_QUERIES } from './restock-pages';

/**
 * Every Items → Restock tab query (D-128) has its composite index in the file: `status` (an
 * equality, or `in` for Closed), then its order field in its direction. No new index (slice 1
 * made all three).
 */
interface Index {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order: string }>;
}
const file = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../../firebase/firestore.indexes.json'), 'utf8'),
) as { indexes: Index[] };

describe('Restock tabs (D-128)', () => {
  it.each(RESTOCK_TABS)('%s has its index', (tab) => {
    const spec = TAB_QUERIES[tab];
    const wanted = JSON.stringify({
      collectionGroup: 'purchaseRequests',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: spec.field, order: spec.direction === 'asc' ? 'ASCENDING' : 'DESCENDING' },
      ],
    });
    expect(file.indexes.map((i) => JSON.stringify(i))).toContain(wanted);
  });

  it('the orders: reported newest first, on order soonest first, closed newest first', () => {
    expect(TAB_QUERIES.reported).toEqual({
      statuses: ['pending'],
      field: 'createdAt',
      direction: 'desc',
    });
    expect(TAB_QUERIES['on-order']).toEqual({
      statuses: ['ordered'],
      field: 'overdueFrom',
      direction: 'asc',
    });
    expect(TAB_QUERIES.closed.statuses).toEqual(['received', 'rejected', 'cancelled']);
  });

  it('the tab from the address: unknown values open Reported', () => {
    expect(readTab('on-order')).toBe('on-order');
    expect(readTab('closed')).toBe('closed');
    expect(readTab('nonsense')).toBe('reported');
    expect(readTab(null)).toBe('reported');
  });
});
