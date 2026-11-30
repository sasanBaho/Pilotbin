import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  cancelPurchaseRequestInputSchema,
  HISTORY_MAX,
  historyEntryId,
  MARK_ORDERED_MAX,
  markOrderedInputSchema,
  MAX_ARRIVAL_CHANGES,
  MAX_RECEIPTS,
  purchaseOrderDocSchema,
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
  receiveItemInputSchema,
  rejectPurchaseRequestInputSchema,
  reportLowStockInputSchema,
  RESTOCK_NOTE_MAX,
  restockEventId,
  sendFollowUpInputSchema,
  updateExpectedArrivalInputSchema,
} from './purchase-requests';
import { validDocs } from './test-fixtures';

const pending = validDocs['companies/{cid}/purchaseRequests/{requestId}'];
const entry = validDocs['companies/{cid}/purchaseRequests/{requestId}/history/{entryId}'];
const order = validDocs['companies/{cid}/purchaseOrders/{orderId}'];
const at = pending.createdAt;
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const without = (value: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

describe('limits (D-125), as literals', () => {
  it('notes 200; 20 deliveries, 10 date changes, 50 per Mark as ordered; history at most 52', () => {
    expect(RESTOCK_NOTE_MAX).toBe(200);
    expect(MAX_RECEIPTS).toBe(20);
    expect(MAX_ARRIVAL_CHANGES).toBe(10);
    expect(MARK_ORDERED_MAX).toBe(50);
    // 1 report + 20 follow-ups + 1 order + 10 date changes + 20 deliveries.
    expect(HISTORY_MAX).toBe(52);
  });

  it('history IDs are zero-padded, so ID order is write order', () => {
    expect(historyEntryId(1, 'reported')).toBe('0001_reported');
    expect(historyEntryId(7, 'ordered')).toBe('0007_ordered');
    expect(historyEntryId(52, 'received_complete')).toBe('0052_received_complete');
    const ids = [12, 2, 52, 9].map((n) => historyEntryId(n, 'follow_up'));
    expect([...ids].sort()).toEqual([2, 9, 12, 52].map((n) => historyEntryId(n, 'follow_up')));
  });

  it('event IDs are deterministic', () => {
    expect(restockEventId.created('abc')).toBe('request_created_abc');
    expect(restockEventId.followUp('abc', 3)).toBe('request_follow_up_abc_3');
    expect(restockEventId.rejected('abc')).toBe('request_rejected_abc');
    expect(restockEventId.cancelled('abc')).toBe('request_cancelled_abc');
  });
});

describe('purchaseRequests (D-125)', () => {
  const ordered = {
    ...pending,
    status: 'ordered',
    orderedBy: 'alice',
    orderedByName: 'Alice Manager',
    orderedAt: at,
    expectedArrivalDate: '2026-11-05',
    overdueFrom: at,
    version: 2,
  };
  const closed = (reason: string, status: string, extra: Record<string, unknown> = {}) => ({
    ...pending,
    status,
    closedAt: at,
    closedBy: 'alice',
    closedByName: 'Alice Manager',
    closeReason: reason,
    version: 2,
    ...extra,
  });

  it('accepts a pending report, an order, and each way of closing', () => {
    expect(purchaseRequestDocSchema.parse(pending)).toMatchObject({ status: 'pending' });
    expect(ok(purchaseRequestDocSchema, ordered)).toBe(true);
    expect(
      ok(purchaseRequestDocSchema, closed('rejected', 'rejected', { decisionNote: 'No.' })),
    ).toBe(true);
    expect(ok(purchaseRequestDocSchema, closed('withdrawn', 'cancelled'))).toBe(true);
    expect(
      ok(purchaseRequestDocSchema, closed('cancelled', 'cancelled', { decisionNote: 'x' })),
    ).toBe(true);
    expect(ok(purchaseRequestDocSchema, closed('item_archived', 'cancelled'))).toBe(true);
    expect(
      ok(purchaseRequestDocSchema, {
        ...ordered,
        ...closed('received', 'received'),
        ...without(ordered, 'status', 'version'),
        status: 'received',
        receivedQuantity: 10,
        receiptCount: 1,
        lastReceivedAt: at,
        lastReceivedBy: 'bob',
        lastReceivedByName: 'Bob Employee',
      }),
    ).toBe(true);
  });

  it.each([
    ['an unknown key', { ...pending, extra: 1 }],
    ['a note over 200', { ...pending, note: 'x'.repeat(201) }],
    ['a blank note', { ...pending, note: '   ' }],
    ['a suggested quantity of 0', { ...pending, suggestedQuantity: 0 }],
    [
      'more than 20 follow-ups',
      { ...pending, followUpCount: 21, lastFollowUpAt: at, lastFollowUpBy: 'bob' },
    ],
    ['a follow-up count without when', { ...pending, followUpCount: 1 }],
    ['a follow-up without who', { ...pending, followUpCount: 1, lastFollowUpAt: at }],
    ['a pending report with order details', { ...pending, orderedAt: at }],
    ['an order without its date', without(ordered, 'expectedArrivalDate')],
    ['an order without overdueFrom', without(ordered, 'overdueFrom')],
    ['a time without a date', { ...pending, expectedArrivalTime: '10:00' }],
    ['a delivery on a report', { ...pending, receivedQuantity: 1, receiptCount: 1 }],
    ['21 deliveries', { ...ordered, receiptCount: 21 }],
    ['11 date changes', { ...ordered, arrivalChangeCount: 11 }],
    ['a supplier without its name', { ...ordered, supplierId: 'supplierAAAAAAAAAAA1' }],
    ['an open request with closing fields', { ...pending, closedAt: at }],
    [
      'a closed request without its reason',
      without(closed('withdrawn', 'cancelled'), 'closeReason'),
    ],
    [
      'a reason that doesn’t match the status',
      closed('rejected', 'cancelled', { decisionNote: 'x' }),
    ],
    ['Don’t order without a reason', closed('rejected', 'rejected')],
    ['a reason on a pending report', { ...pending, decisionNote: 'x' }],
    [
      'archiving an order',
      { ...closed('item_archived', 'cancelled'), ...without(ordered, 'status', 'version') },
    ],
    ['version 53', { ...pending, version: 53 }],
    ['the old expectedArrivalAt', { ...pending, expectedArrivalAt: at }],
  ])('refuses %s', (_label, doc) => {
    expect(ok(purchaseRequestDocSchema, doc)).toBe(false);
  });
});

describe('history entries and orders', () => {
  it('accepts an entry; refuses a note, an unknown type or a missing actor', () => {
    expect(ok(purchaseRequestHistoryDocSchema, entry)).toBe(true);
    expect(ok(purchaseRequestHistoryDocSchema, { ...entry, note: 'x' })).toBe(false);
    expect(ok(purchaseRequestHistoryDocSchema, { ...entry, type: 'created' })).toBe(false);
    expect(ok(purchaseRequestHistoryDocSchema, without(entry, 'actorUid'))).toBe(false);
    expect(ok(purchaseRequestHistoryDocSchema, { ...entry, followUpNumber: 21 })).toBe(false);
  });

  it('an order groups 2–50 distinct requests and counts them', () => {
    expect(ok(purchaseOrderDocSchema, order)).toBe(true);
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `req${String(i).padStart(17, '0')}`);
    expect(ok(purchaseOrderDocSchema, { ...order, requestIds: ids(1), itemCount: 1 })).toBe(false);
    expect(ok(purchaseOrderDocSchema, { ...order, requestIds: ids(50), itemCount: 50 })).toBe(true);
    expect(ok(purchaseOrderDocSchema, { ...order, requestIds: ids(51), itemCount: 51 })).toBe(
      false,
    );
    expect(ok(purchaseOrderDocSchema, { ...order, itemCount: 3 })).toBe(false);
    const [first] = ids(1);
    expect(ok(purchaseOrderDocSchema, { ...order, requestIds: [first, first] })).toBe(false);
    expect(ok(purchaseOrderDocSchema, { ...order, number: 7 })).toBe(false);
  });
});

describe('callable inputs (slice 1)', () => {
  const companyId = '0123456789abcdef0123456789abcdef';
  const requestId = '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a';
  const itemId = 'itemAAAAAAAAAAAAAAA1';
  const purchaseRequestId = 'reqAAAAAAAAAAAAAAAA1';

  it('reportLowStock: optional suggested quantity (> 0) and note (1–200, one line)', () => {
    const base = { companyId, itemId, requestId };
    expect(ok(reportLowStockInputSchema, base)).toBe(true);
    expect(
      ok(reportLowStockInputSchema, { ...base, suggestedQuantity: 2.5, note: 'Last box.' }),
    ).toBe(true);
    // One line, as D-086's notes: line breaks and runs of spaces become one space.
    expect(reportLowStockInputSchema.parse({ ...base, note: ' Last\n box.  ' }).note).toBe(
      'Last box.',
    );
    for (const bad of [
      { ...base, suggestedQuantity: 0 },
      { ...base, suggestedQuantity: -1 },
      { ...base, suggestedQuantity: 1_000_000_001 },
      { ...base, note: '' },
      { ...base, note: 'x'.repeat(201) },
      { ...base, note: ' \n ' },
      { ...base, requestedBy: 'alice' },
      { ...base, itemId: 'short' },
      { companyId, itemId },
    ]) {
      expect(ok(reportLowStockInputSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('sendFollowUp, cancel and reject', () => {
    const base = { companyId, purchaseRequestId, requestId };
    expect(ok(sendFollowUpInputSchema, base)).toBe(true);
    expect(ok(sendFollowUpInputSchema, { ...base, note: 'Please' })).toBe(false);
    expect(ok(cancelPurchaseRequestInputSchema, base)).toBe(true);
    expect(ok(cancelPurchaseRequestInputSchema, { ...base, note: 'Found more.' })).toBe(true);
    expect(ok(cancelPurchaseRequestInputSchema, { ...base, note: '' })).toBe(false);
    expect(ok(rejectPurchaseRequestInputSchema, { ...base, note: 'Discontinued.' })).toBe(true);
    expect(ok(rejectPurchaseRequestInputSchema, base)).toBe(false);
    expect(ok(rejectPurchaseRequestInputSchema, { ...base, note: 'x'.repeat(201) })).toBe(false);
  });
});

describe('callable inputs (slice 2)', () => {
  const companyId = '0123456789abcdef0123456789abcdef';
  const requestId = '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a';
  const rid = (i: number) => `req${String(i).padStart(17, '0')}`;
  const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ purchaseRequestId: rid(i) }));
  const order = (target: unknown, extra: Record<string, unknown> = {}) => ({
    companyId,
    requestId,
    target,
    expectedArrivalDate: '2026-11-05',
    ...extra,
  });

  it('markOrdered: 1–50 distinct reports, or one item; a date is required; a time is HH:MM', () => {
    expect(ok(markOrderedInputSchema, order({ kind: 'requests', lines: lines(1) }))).toBe(true);
    expect(ok(markOrderedInputSchema, order({ kind: 'requests', lines: lines(50) }))).toBe(true);
    expect(
      ok(
        markOrderedInputSchema,
        order(
          { kind: 'item', itemId: 'itemAAAAAAAAAAAAAAA1', orderedQuantity: 12 },
          {
            expectedArrivalTime: '14:30',
            supplierId: 'supplierAAAAAAAAAAA1',
          },
        ),
      ),
    ).toBe(true);
    for (const bad of [
      order({ kind: 'requests', lines: [] }),
      order({ kind: 'requests', lines: lines(51) }),
      order({ kind: 'requests', lines: [...lines(1), ...lines(1)] }),
      order({ kind: 'requests', lines: [{ purchaseRequestId: rid(0), orderedQuantity: 0 }] }),
      order({ kind: 'requests', lines: lines(1) }, { expectedArrivalDate: '2026-02-30' }),
      order({ kind: 'requests', lines: lines(1) }, { expectedArrivalTime: '9:00' }),
      { companyId, requestId, target: { kind: 'requests', lines: lines(1) } },
      order({ kind: 'item', itemId: 'itemAAAAAAAAAAAAAAA1', lines: lines(1) }),
    ]) {
      expect(ok(markOrderedInputSchema, bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('updateExpectedArrival and receiveItem', () => {
    const base = { companyId, purchaseRequestId: rid(0), requestId };
    expect(
      ok(updateExpectedArrivalInputSchema, { ...base, expectedArrivalDate: '2026-11-05' }),
    ).toBe(true);
    expect(ok(updateExpectedArrivalInputSchema, base)).toBe(false);
    const receive = { ...base, quantity: 6, complete: false };
    expect(ok(receiveItemInputSchema, receive)).toBe(true);
    expect(ok(receiveItemInputSchema, { ...receive, quantity: 0, complete: true })).toBe(true);
    expect(
      ok(receiveItemInputSchema, { ...receive, expectedQuantity: 4, note: 'Box 1 of 2.' }),
    ).toBe(true);
    expect(ok(receiveItemInputSchema, { ...receive, quantity: -1 })).toBe(false);
    expect(ok(receiveItemInputSchema, { ...base, quantity: 6 })).toBe(false);
    expect(ok(receiveItemInputSchema, { ...receive, note: 'x'.repeat(201) })).toBe(false);
  });

  it('event IDs for ordering, date changes and deliveries', () => {
    expect(restockEventId.ordered('abc')).toBe('request_ordered_abc');
    expect(restockEventId.etaChanged('abc', 4)).toBe('request_eta_abc_4');
    expect(restockEventId.received('abc', 5)).toBe('request_received_abc_5');
  });
});

describe('indexes (D-125)', () => {
  const file = JSON.parse(
    readFileSync(new URL('../../../../firebase/firestore.indexes.json', import.meta.url), 'utf8'),
  ) as {
    indexes: Array<{ collectionGroup: string; queryScope: string }>;
    fieldOverrides: Array<{ collectionGroup: string; fieldPath: string; indexes: unknown[] }>;
  };
  const status = { fieldPath: 'status', order: 'ASCENDING' };

  it("four collection indexes: Reported newest first, On order soonest first, Closed newest first; an item's reports newest first (D-137)", () => {
    expect(file.indexes.filter((i) => i.collectionGroup === 'purchaseRequests')).toEqual([
      {
        collectionGroup: 'purchaseRequests',
        queryScope: 'COLLECTION',
        fields: [status, { fieldPath: 'createdAt', order: 'DESCENDING' }],
      },
      {
        collectionGroup: 'purchaseRequests',
        queryScope: 'COLLECTION',
        fields: [status, { fieldPath: 'overdueFrom', order: 'ASCENDING' }],
      },
      {
        collectionGroup: 'purchaseRequests',
        queryScope: 'COLLECTION',
        fields: [status, { fieldPath: 'closedAt', order: 'DESCENDING' }],
      },
      {
        collectionGroup: 'purchaseRequests',
        queryScope: 'COLLECTION',
        fields: [
          { fieldPath: 'itemId', order: 'ASCENDING' },
          { fieldPath: 'createdAt', order: 'DESCENDING' },
        ],
      },
    ]);
  });

  it('no collection-group index for requests (no overdue job in Phase 6), none for orders', () => {
    expect(
      file.indexes.filter(
        (i) => i.collectionGroup === 'purchaseOrders' || i.queryScope === 'COLLECTION_GROUP',
      ),
    ).toEqual([
      // D-180: the email dispatcher's two collection-group queries.
      expect.objectContaining({ collectionGroup: 'events', queryScope: 'COLLECTION_GROUP' }),
      expect.objectContaining({
        collectionGroup: 'notificationDeliveries',
        queryScope: 'COLLECTION_GROUP',
      }),
      expect.objectContaining({ collectionGroup: 'billing', queryScope: 'COLLECTION_GROUP' }),
    ]);
  });

  it('the notes are never queried: their single-field indexes are exempted', () => {
    expect(file.fieldOverrides.filter((o) => o.collectionGroup === 'purchaseRequests')).toEqual([
      { collectionGroup: 'purchaseRequests', fieldPath: 'note', indexes: [] },
      { collectionGroup: 'purchaseRequests', fieldPath: 'decisionNote', indexes: [] },
    ]);
  });

  it("66 composite indexes in all (49 before Phase 6; + an item's reports, D-137; + the email dispatcher's two, D-180; + usage analytics' three, D-195; + the word search's eight, D-214)", () => {
    expect(file.indexes).toHaveLength(66);
  });
});
