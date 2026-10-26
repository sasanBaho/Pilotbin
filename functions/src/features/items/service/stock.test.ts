import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** adjustStock (D-083) against the in-memory Firestore. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { fixedClock, lowStockEventId } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { aborted } from '../../../core/fake-firestore.testkit';
import { ADJUST_MAX_ATTEMPTS, adjustStock, movementIdFor } from './stock';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-22T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const base = `companies/${CID}`;
const context = (uid: string, role: 'manager' | 'employee') =>
  ({
    companyId: CID,
    uid,
    role,
    capability: 'adjust_stock',
    displayName: uid === 'bob' ? 'Bob Employee' : 'Alice Manager',
  }) as unknown as CompanyContext;
const alice = context('alice', 'manager');
const bob = context('bob', 'employee');
const deps = { clock: fixedClock(NOW) };
const REQ = '00000000-0000-4000-8000-000000000001';
let requests = 0;
const nextReq = () => `00000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;

function seed({
  quantity = 10,
  minQuantity = 4,
  precision = 0,
  status = 'active',
  allowNegativeStock = false,
  trialEndsAt = NOW.getTime() + 60_000,
}: {
  quantity?: number;
  minQuantity?: number | null;
  precision?: number;
  status?: string;
  allowNegativeStock?: boolean;
  trialEndsAt?: number;
} = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  for (const [uid, role] of [
    ['alice', 'manager'],
    ['bob', 'employee'],
  ] as const) {
    store.docs.set(`${base}/members/${uid}`, { uid, role, status: 'active', displayName: uid });
  }
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(trialEndsAt),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'box', precision: 0 }],
      allowNegativeStock,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 3,
  });
  store.docs.set(`${base}/items/${ITEM}`, {
    name: 'Tiramisu',
    nameLower: 'tiramisu',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision,
    quantity,
    minQuantity,
    lowStock: minQuantity !== null && quantity <= minQuantity,
    status,
    procurement: { state: 'none' },
    createdAt: ts(0),
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    updatedAt: ts(0),
    updatedBy: 'alice',
    version: 7,
  });
}

const delta = (d: number, requestId = nextReq(), who = alice, itemId = ITEM) =>
  adjustStock(who, { companyId: CID, itemId, requestId, mode: 'delta', delta: d }, deps);
const count = (quantity: number, expectedQuantity?: number, who = alice) =>
  adjustStock(
    who,
    {
      companyId: CID,
      itemId: ITEM,
      requestId: nextReq(),
      mode: 'set',
      quantity,
      ...(expectedQuantity === undefined ? {} : { expectedQuantity }),
    },
    deps,
  );
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
};
const item = () => store.docs.get(`${base}/items/${ITEM}`) ?? {};
const under = (prefix: string) =>
  [...store.docs.entries()].filter(([path]) => path.startsWith(`${base}/${prefix}/`));

beforeEach(() => {
  seed();
});

describe('a change and a count', () => {
  it('"Used 2": quantity, low stock, updatedAt and updatedBy; version untouched; one movement; no audit', async () => {
    const result = await delta(-2, REQ, bob);
    const id = movementIdFor(bob, REQ);
    expect(result).toEqual({
      movementId: id,
      applied: true,
      previousQuantity: 10,
      newQuantity: 8,
      delta: -2,
      quantity: 8,
      lowStock: false,
    });
    expect(item()).toMatchObject({
      quantity: 8,
      lowStock: false,
      updatedBy: 'bob',
      version: 7,
    });
    expect((item()['updatedAt'] as Timestamp).toMillis()).toBe(NOW.getTime());
    expect(under('stockMovements')).toEqual([
      [
        `${base}/stockMovements/${id}`,
        {
          itemId: ITEM,
          itemName: 'Tiramisu',
          unit: 'box',
          previousQuantity: 10,
          newQuantity: 8,
          delta: -2,
          source: { type: 'manual' },
          mode: 'delta',
          performedBy: 'bob',
          performedByName: 'Bob Employee',
          requestId: REQ,
          // All four usage amounts, the counted ones as explicit zeros (D-101).
          usage: { at: ts(NOW.getTime()), used: 2, received: 0, countedLower: 0, countedHigher: 0 },
          createdAt: ts(NOW.getTime()),
        },
      ],
    ]);
    expect(item()['usageFrom']).toEqual(ts(NOW.getTime()));
    // Set once: a later change keeps when usage began (D-101).
    store.docs.set(`${base}/items/${ITEM}`, { ...item(), usageFrom: ts(1_000) });
    await delta(-1, '00000000-0000-4000-8000-0000000000c1', bob);
    expect(item()['usageFrom']).toEqual(ts(1_000));
    expect(id).toMatch(/^mv_[A-Za-z0-9]{20}$/);
    expect(under('auditLog')).toEqual([]);
  });

  it('"Add stock 5" and a count: the count stores its difference as the delta', async () => {
    expect((await delta(5)).quantity).toBe(15);
    const counted = await count(14);
    expect(counted).toMatchObject({ previousQuantity: 15, newQuantity: 14, delta: -1 });
    const modes = under('stockMovements').map(([, m]) => m['mode']);
    expect(modes.sort()).toEqual(['delta', 'set']);
  });

  it('a count that matches records a movement with delta 0', async () => {
    const result = await count(10);
    expect(result).toMatchObject({ applied: true, delta: 0, newQuantity: 10 });
    expect(under('stockMovements')).toHaveLength(1);
  });

  it('exact at the precision: 0.1 + 0.2 is 0.3; more decimals than the item has are refused', async () => {
    seed({ quantity: 0.1, precision: 2, minQuantity: null });
    expect((await delta(0.2)).quantity).toBe(0.3);
    seed({ quantity: 3, precision: 0 });
    expect(await code(delta(0.5))).toBe('INVALID_INPUT');
    expect(store.committed).toEqual([]);
  });
});

describe('refusals write nothing', () => {
  it('archived: ITEM_ARCHIVED; missing: ENTRY_NOT_FOUND', async () => {
    seed({ status: 'archived' });
    expect(await code(delta(-1))).toBe('ITEM_ARCHIVED');
    expect(await code(delta(-1, nextReq(), alice, 'missingAAAAAAAAAAAA1'))).toBe('ENTRY_NOT_FOUND');
    expect(store.committed).toEqual([]);
  });

  it('a read-only company: ENTITLEMENT_READ_ONLY', async () => {
    seed({ trialEndsAt: NOW.getTime() - 1000 });
    expect(await code(delta(-1))).toBe('ENTITLEMENT_READ_ONLY');
    expect(store.committed).toEqual([]);
  });

  it('a count whose expected quantity moved: QUANTITY_CHANGED; "Save anyway" goes through', async () => {
    expect(await code(count(14, 12))).toBe('QUANTITY_CHANGED');
    expect(store.committed).toEqual([]);
    expect(await count(14, 10)).toMatchObject({ newQuantity: 14 });
    expect(await count(9)).toMatchObject({ previousQuantity: 14, newQuantity: 9 });
  });
});

describe('negative stock (FR-STK-05)', () => {
  it('off: below 0 is refused; down to exactly 0 is allowed', async () => {
    seed({ quantity: 3 });
    expect(await code(delta(-4))).toBe('NEGATIVE_STOCK_NOT_ALLOWED');
    expect(store.committed).toEqual([]);
    expect((await delta(-3)).quantity).toBe(0);
  });

  it('off, already negative: raising is allowed, lowering is not', async () => {
    seed({ quantity: -5, minQuantity: null });
    expect((await delta(2)).quantity).toBe(-3);
    expect(await code(delta(-1))).toBe('NEGATIVE_STOCK_NOT_ALLOWED');
  });

  it('on: a change may go below 0', async () => {
    seed({ quantity: 3, allowNegativeStock: true });
    expect((await delta(-5)).quantity).toBe(-2);
  });
});

describe('a retry (FR-STK-04)', () => {
  it('the same request again reports the first movement and changes nothing', async () => {
    const first = await delta(-2, REQ);
    const writes = store.committed.length;
    const again = await delta(-2, REQ);
    expect(again).toEqual({ ...first, applied: false });
    expect(store.committed).toHaveLength(writes);
    expect(item()['quantity']).toBe(8);
    expect(under('stockMovements')).toHaveLength(1);
  });

  it("another person's identical requestId is a different movement", async () => {
    await delta(-1, REQ, alice);
    await delta(-1, REQ, bob);
    expect(under('stockMovements')).toHaveLength(2);
    expect(item()['quantity']).toBe(8);
  });

  it('the same requestId on another item is refused', async () => {
    store.docs.set(`${base}/items/otherAAAAAAAAAAAAAA1`, {
      ...item(),
      name: 'Other',
      nameLower: 'other',
    });
    await delta(-1, REQ);
    expect(await code(delta(-1, REQ, alice, 'otherAAAAAAAAAAAAAA1'))).toBe('INVALID_INPUT');
  });
});

describe('the one low-stock event (FR-LOW-04, D-083)', () => {
  const events = () => under('events');

  it('the change that makes the item low writes one event, keyed by its movement', async () => {
    const result = await delta(-6, REQ); // 10 → 4, minimum 4
    expect(result.lowStock).toBe(true);
    const id = lowStockEventId(ITEM, result.movementId);
    expect(events()).toEqual([
      [
        `${base}/events/${id}`,
        {
          type: 'item.low_stock',
          dedupeKey: expect.stringMatching(/^low_stock_[0-9a-f]{40}$/) as unknown,
          payload: {
            itemId: ITEM,
            itemName: 'Tiramisu',
            unit: 'box',
            quantity: 4,
            minQuantity: 4,
            movementId: result.movementId,
          },
          createdAt: ts(NOW.getTime()),
          processing: 'pending',
        },
      ],
    ]);
  });

  it('staying low, or a retry, writes no second event; back above and down again writes another', async () => {
    await delta(-6, REQ);
    await delta(-6, REQ); // retry
    await delta(-1); // 3: still low
    expect(events()).toHaveLength(1);
    await delta(5); // 8: not low
    await count(2); // low again
    expect(events()).toHaveLength(2);
  });

  it('with no minimum there is never an event, even at 0 or below', async () => {
    seed({ quantity: 2, minQuantity: null, allowNegativeStock: true });
    await delta(-2);
    await delta(-3);
    expect(item()['lowStock']).toBe(false);
    expect(events()).toEqual([]);
  });
});

describe('a busy item (D-083)', () => {
  it('tries the transaction 10 times: nine conflicts still land once, ten give up', async () => {
    expect(ADJUST_MAX_ATTEMPTS).toBe(10);
    store.beforeCommit = (attempt) => {
      if (attempt < 10) throw aborted();
    };
    expect((await delta(-1)).quantity).toBe(9);
    expect(store.attempts).toBe(10);
    expect(under('stockMovements')).toHaveLength(1);

    seed();
    store.beforeCommit = () => {
      throw aborted();
    };
    await expect(delta(-1)).rejects.toMatchObject({ code: 10 });
    expect(store.attempts).toBe(10);
    expect(store.committed).toEqual([]);
  });
});

describe('the note (D-086)', () => {
  const withNote = (note: string, requestId = nextReq(), d = -1) =>
    adjustStock(
      alice,
      { companyId: CID, itemId: ITEM, requestId, mode: 'delta', delta: d, note },
      deps,
    );

  it('is stored on the movement, and only there: no event, no audit entry carries it', async () => {
    const result = await withNote('Spilled behind the counter', REQ, -6); // crosses the minimum
    expect(under('stockMovements').map(([, m]) => m['note'])).toEqual([
      'Spilled behind the counter',
    ]);
    expect(result.lowStock).toBe(true);
    const elsewhere = JSON.stringify([under('events'), under('auditLog'), item()]);
    expect(elsewhere).not.toContain('Spilled');
  });

  it('a retry with the same request ID keeps the first note', async () => {
    await withNote('First words', REQ);
    const again = await withNote('Second thoughts', REQ);
    expect(again.applied).toBe(false);
    const notes = under('stockMovements').map(([, m]) => m['note']);
    expect(notes).toEqual(['First words']);
  });

  it('a count can carry one too; without one the field is absent', async () => {
    await adjustStock(
      alice,
      {
        companyId: CID,
        itemId: ITEM,
        requestId: nextReq(),
        mode: 'set',
        quantity: 9,
        note: 'Shelf count',
      },
      deps,
    );
    await delta(-1);
    const notes = under('stockMovements').map(([, m]) => m['note']);
    expect(notes.sort()).toEqual(['Shelf count', undefined]);
  });
});
