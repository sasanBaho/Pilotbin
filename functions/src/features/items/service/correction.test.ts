import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** correctMovement (D-091) against the in-memory Firestore. */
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

import {
  correctionMovementId,
  fixedClock,
  planItemAnalytics,
  initialMovementId,
  lowStockEventId,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { correctMovement } from './correction';
import { adjustStock } from './stock';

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

const adjust = async (
  change: { mode: 'delta'; delta: number } | { mode: 'set'; quantity: number },
  who = bob,
) =>
  (await adjustStock(who, { companyId: CID, itemId: ITEM, requestId: nextReq(), ...change }, deps))
    .movementId;
const correct = (movementId: string, intendedDelta: number, requestId = nextReq(), who = alice) =>
  correctMovement(
    who,
    { companyId: CID, movementId, requestId, intendedDelta, note: 'Recounted the shelf' },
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
const movement = (id: string) => store.docs.get(`${base}/stockMovements/${id}`);
const under = (prefix: string) =>
  [...store.docs.entries()].filter(([path]) => path.startsWith(`${base}/${prefix}/`));

beforeEach(() => {
  seed({ quantity: 12, minQuantity: 4 });
});

describe('what a correction does', () => {
  it('"used 5, it was 3": +2 on the quantity now, as a new movement linked to the original', async () => {
    const used = await adjust({ mode: 'delta', delta: -5 }); // 12 → 7
    await adjust({ mode: 'delta', delta: 1 }); // 7 → 8 meanwhile
    const result = await correct(used, -3, REQ);
    const id = correctionMovementId(used);
    expect(result).toEqual({
      movementId: id,
      applied: true,
      previousQuantity: 8,
      newQuantity: 10,
      delta: 2,
      quantity: 10,
      lowStock: false,
    });
    expect(movement(id)).toEqual({
      itemId: ITEM,
      itemName: 'Tiramisu',
      unit: 'box',
      previousQuantity: 8,
      newQuantity: 10,
      delta: 2,
      source: { type: 'correction', refId: used },
      correctsMovementId: used,
      performedBy: 'alice',
      performedByName: 'Alice Manager',
      requestId: REQ,
      note: 'Recounted the shelf',
      // "Used 5" should have been "used 3": Used −2, in the original's period (D-101).
      usage: { at: ts(NOW.getTime()), used: -2, received: 0, countedLower: 0, countedHigher: 0 },
      createdAt: ts(NOW.getTime()),
    });
    // The original is untouched; the item's version too; no audit entry.
    expect(movement(used)).toMatchObject({ delta: -5, newQuantity: 7 });
    expect(item()).toMatchObject({ quantity: 10, version: 7, updatedBy: 'alice' });
    expect(under('auditLog')).toEqual([]);
  });

  it('0 undoes a change exactly; a count and the starting quantity can be corrected too', async () => {
    const used = await adjust({ mode: 'delta', delta: -2 }); // 12 → 10
    expect((await correct(used, 0)).quantity).toBe(12);
    const counted = await adjust({ mode: 'set', quantity: 9 }, alice); // 12 → 9, delta −3
    expect((await correct(counted, -1)).quantity).toBe(11);
    store.docs.set(`${base}/stockMovements/${initialMovementId(ITEM)}`, {
      itemId: ITEM,
      itemName: 'Tiramisu',
      unit: 'box',
      previousQuantity: 0,
      newQuantity: 12,
      delta: 12,
      source: { type: 'initial' },
      performedBy: 'alice',
      performedByName: 'Alice Manager',
      requestId: '00000000-0000-4000-8000-0000000000ff',
      createdAt: ts(0),
    });
    // It started at 10, not 12.
    expect((await correct(initialMovementId(ITEM), 10)).quantity).toBe(9);
  });
});

describe('usage (D-101)', () => {
  const EARLIER = Date.UTC(2026, 8, 30, 12); // 30 Sep: an earlier month
  const seedOriginal = (id: string, delta: number, usage?: Record<string, unknown>) =>
    store.docs.set(`${base}/stockMovements/${id}`, {
      itemId: ITEM,
      itemName: 'Tiramisu',
      unit: 'box',
      previousQuantity: 12 - delta,
      newQuantity: 12,
      delta,
      source: { type: 'manual' },
      mode: 'delta',
      performedBy: 'bob',
      performedByName: 'Bob Employee',
      requestId: '00000000-0000-4000-8000-0000000000ee',
      ...(usage === undefined ? {} : { usage }),
      createdAt: ts(EARLIER),
    });

  it("counts in the corrected movement's period, not the month it is made", async () => {
    seedOriginal('mv_september', -5, {
      at: ts(EARLIER),
      used: 5,
      received: 0,
      countedLower: 0,
      countedHigher: 0,
    });
    await correct('mv_september', -3);
    expect(movement(correctionMovementId('mv_september'))?.['usage']).toEqual({
      at: ts(EARLIER),
      used: -2,
      received: 0,
      countedLower: 0,
      countedHigher: 0,
    });
  });

  it('a correction that changes direction moves the amounts between Used and Received', async () => {
    seedOriginal('mv_flip', -5, {
      at: ts(EARLIER),
      used: 5,
      received: 0,
      countedLower: 0,
      countedHigher: 0,
    });
    await correct('mv_flip', 1); // "used 5" should have been "added 1"
    expect(movement(correctionMovementId('mv_flip'))?.['usage']).toEqual({
      at: ts(EARLIER),
      used: -5,
      received: 1,
      countedLower: 0,
      countedHigher: 0,
    });
  });

  it('a correction of a movement from before usage adds nothing, at its own time', async () => {
    seedOriginal('mv_old', -5);
    await correct('mv_old', -3);
    expect(movement(correctionMovementId('mv_old'))?.['usage']).toEqual({
      at: ts(NOW.getTime()),
      used: 0,
      received: 0,
      countedLower: 0,
      countedHigher: 0,
    });
  });

  it('the item records when its usage began, once', async () => {
    seedOriginal('mv_first', -5);
    expect(item()['usageFrom']).toBeUndefined();
    await correct('mv_first', -3);
    expect(item()['usageFrom']).toEqual(ts(NOW.getTime()));
  });
});

describe('one correction per movement', () => {
  it('another correction of the same movement is ALREADY_CORRECTED; a retry reports the first', async () => {
    const used = await adjust({ mode: 'delta', delta: -5 });
    const first = await correct(used, -3, REQ);
    expect(await correct(used, -3, REQ)).toEqual({ ...first, applied: false });
    expect(await code(correct(used, -4))).toBe('ALREADY_CORRECTED');
    expect(under('stockMovements')).toHaveLength(2);
    expect(item()['quantity']).toBe(9);
  });

  it('a correction itself is not correctable; a missing movement is ENTRY_NOT_FOUND', async () => {
    const used = await adjust({ mode: 'delta', delta: -5 });
    await correct(used, -3);
    const writes = store.committed.length;
    // The input schema only lets mv_ and init_ IDs through; the service checks the type too.
    store.docs.set(`${base}/stockMovements/mv_${'C'.repeat(20)}`, {
      ...movement(correctionMovementId(used)),
    });
    expect(await code(correct(`mv_${'C'.repeat(20)}`, 0))).toBe('MOVEMENT_NOT_CORRECTABLE');
    expect(await code(correct(`mv_${'Z'.repeat(20)}`, 0))).toBe('ENTRY_NOT_FOUND');
    expect(store.committed).toHaveLength(writes); // the copy above was seeded, not committed
  });

  it('a delivery is DELIVERY_NOT_CORRECTABLE (D-125: fixed with Update), writing nothing', async () => {
    const added = await adjust({ mode: 'delta', delta: 5 });
    const writes = store.committed.length;
    store.docs.set(`${base}/stockMovements/mv_${'D'.repeat(20)}`, {
      ...movement(added),
      source: { type: 'delivery', refId: 'reqAAAAAAAAAAAAAAAA1' },
    });
    expect(await code(correct(`mv_${'D'.repeat(20)}`, 0))).toBe('DELIVERY_NOT_CORRECTABLE');
    expect(store.committed).toHaveLength(writes);
  });
});

describe('refusals write nothing', () => {
  it('nothing to correct, too many decimals, archived, read-only', async () => {
    const used = await adjust({ mode: 'delta', delta: -5 });
    // Counted the same way before and after: the change's own analytics are `set`s (D-195).
    const writes = store.committed.filter((w) => w.op !== 'set').length;
    expect(await code(correct(used, -5))).toBe('INVALID_INPUT');
    expect(await code(correct(used, -2.5))).toBe('INVALID_INPUT');
    store.docs.set(`${base}/items/${ITEM}`, { ...item(), status: 'archived' });
    expect(await code(correct(used, -3))).toBe('ITEM_ARCHIVED');
    store.docs.set(`${base}/items/${ITEM}`, { ...item(), status: 'active' });
    store.docs.set(`${base}/billing/subscription`, {
      ...store.docs.get(`${base}/billing/subscription`),
      trialEndsAt: ts(NOW.getTime() - 1000),
    });
    expect(await code(correct(used, -3))).toBe('ENTITLEMENT_READ_ONLY');
    expect(store.committed.filter((w) => w.op !== 'set')).toHaveLength(writes);
  });

  it('negative stock off: a correction that would go below 0 is refused', async () => {
    seed({ quantity: 3, minQuantity: null });
    const added = await adjust({ mode: 'delta', delta: 2 }); // 3 → 5
    await adjust({ mode: 'delta', delta: -5 }); // 5 → 0
    // "It was added 0": −2 from 0.
    expect(await code(correct(added, 0))).toBe('NEGATIVE_STOCK_NOT_ALLOWED');
  });
});

describe('the low-stock event', () => {
  it('a correction that makes the item low writes the one event, keyed by the correction', async () => {
    const added = await adjust({ mode: 'delta', delta: 3 }); // 12 → 15
    const result = await correct(added, -8); // −11: 15 → 4, low
    expect(result.lowStock).toBe(true);
    expect(under('events').map(([path]) => path)).toEqual([
      `${base}/events/${lowStockEventId(ITEM, correctionMovementId(added))}`,
    ]);
  });
});

describe('usage analytics (D-195): what each change cost, and its month', () => {
  const COST = `${base}/itemCosts/${ITEM}`;
  const setCost = (unitCostMinor: number) =>
    store.docs.set(COST, { unitCostMinor, updatedAt: ts(0), updatedBy: 'alice', version: 1 });
  const at = (iso: string) => ({ clock: fixedClock(new Date(iso)) });
  const adjustAt = async (iso: string, delta: number) =>
    (
      await adjustStock(
        bob,
        { companyId: CID, itemId: ITEM, requestId: nextReq(), mode: 'delta', delta },
        at(iso),
      )
    ).movementId;
  const costOf = (movementId: string) => store.docs.get(`${base}/movementCosts/${movementId}`);
  const month = (key: string) => store.docs.get(`${base}/usageMonths/${ITEM}_${key}`);

  beforeEach(() => {
    // A trial long enough for the November changes below.
    seed({ quantity: 12, minQuantity: 4, trialEndsAt: NOW.getTime() + 60 * 86_400_000 });
  });

  it('a change priced at the unit cost now, in its month and day (the company’s zone)', async () => {
    setCost(1250);
    const used = await adjust({ mode: 'delta', delta: -5 });
    expect(costOf(used)).toEqual({
      itemId: ITEM,
      at: ts(NOW.getTime()),
      unitCostMinor: 1250,
      currency: 'USD',
      usedCostMinor: 6250,
      receivedCostMinor: 0,
    });
    expect(month('2026-10')).toEqual({
      itemId: ITEM,
      month: '2026-10',
      currency: 'USD',
      unit: 'box',
      mixedUnits: false,
      used: 5,
      received: 0,
      usedCostMinor: 6250,
      receivedCostMinor: 0,
      usedUnpriced: 0,
      days: { '22': { used: 5, usedCostMinor: 6250 } },
      updatedAt: ts(NOW.getTime()),
    });
  });

  it('changes add up in the month; received counts too', async () => {
    setCost(1250);
    await adjust({ mode: 'delta', delta: -5 });
    await adjust({ mode: 'delta', delta: -1 });
    await adjust({ mode: 'delta', delta: 4 });
    expect(month('2026-10')).toMatchObject({
      used: 6,
      received: 4,
      usedCostMinor: 7500,
      receivedCostMinor: 5000,
      days: { '22': { used: 6, usedCostMinor: 7500 } },
    });
  });

  it('no unit cost: the units count as unpriced, with no money', async () => {
    const used = await adjust({ mode: 'delta', delta: -5 });
    expect(costOf(used)).toMatchObject({ unitCostMinor: null, currency: null, usedCostMinor: 0 });
    expect(month('2026-10')).toMatchObject({ used: 5, usedCostMinor: 0, usedUnpriced: 5 });
  });

  it('the month is the company’s: 23:00 in Toronto on 31 October is October, not UTC’s November', async () => {
    setCost(100);
    await adjustAt('2026-11-01T03:00:00Z', -2);
    expect(month('2026-10')).toMatchObject({ used: 2, days: { '31': { used: 2 } } });
    expect(month('2026-11')).toBeUndefined();
  });

  it('the company’s currency when it has one', async () => {
    const company = store.docs.get(base) as { settings: Record<string, unknown> };
    store.docs.set(base, { ...company, settings: { ...company.settings, currency: 'CAD' } });
    setCost(100);
    const used = await adjust({ mode: 'delta', delta: -1 });
    expect(costOf(used)).toMatchObject({ currency: 'CAD', usedCostMinor: 100 });
    expect(month('2026-10')).toMatchObject({ currency: 'CAD' });
  });

  it('a confirming count (no change) adds nothing', async () => {
    setCost(100);
    await adjust({ mode: 'set', quantity: 12 });
    expect(under('movementCosts')).toEqual([]);
    expect(under('usageMonths')).toEqual([]);
  });

  it('a correction counts in its original’s month, at the cost the original remembered', async () => {
    setCost(1250);
    const used = await adjust({ mode: 'delta', delta: -5 }); // October, at 12.50
    setCost(2000); // the cost changes since
    await adjustAt('2026-11-05T15:00:00Z', -1); // November, at 20.00
    const result = await correctMovement(
      alice,
      {
        companyId: CID,
        movementId: used,
        requestId: nextReq(),
        intendedDelta: -3,
        note: 'Recounted the shelf',
      },
      at('2026-11-05T16:00:00Z'),
    );
    expect(costOf(result.movementId)).toEqual({
      itemId: ITEM,
      at: ts(NOW.getTime()),
      unitCostMinor: 1250,
      currency: 'USD',
      usedCostMinor: -2500,
      receivedCostMinor: 0,
    });
    expect(month('2026-10')).toMatchObject({
      used: 3,
      usedCostMinor: 3750,
      days: { '22': { used: 3, usedCostMinor: 3750 } },
    });
    expect(month('2026-11')).toMatchObject({ used: 1, usedCostMinor: 2000 });
  });

  it('the backfill’s plan from the movements and cost history equals what the live path wrote', async () => {
    const history = (n: number, unitCostMinor: number, iso: string) => {
      setCost(unitCostMinor);
      store.docs.set(`${COST}/costHistory/000${String(n)}`, {
        unitCostMinor,
        currency: 'USD',
        at: ts(new Date(iso).getTime()),
        by: 'alice',
      });
    };
    history(1, 1250, '2026-10-01T00:00:00Z');
    const used = await adjust({ mode: 'delta', delta: -5 });
    await adjust({ mode: 'delta', delta: 3 });
    history(2, 2000, '2026-11-01T12:00:00Z');
    await adjustAt('2026-11-05T15:00:00Z', -1);
    await correctMovement(
      alice,
      {
        companyId: CID,
        movementId: used,
        requestId: nextReq(),
        intendedDelta: -3,
        note: 'Recount',
      },
      at('2026-11-05T16:00:00Z'),
    );

    const ms = (value: unknown) => (value as Timestamp).toMillis();
    const movements = under('stockMovements').map(([path, data]) => {
      const m = data as {
        unit: string;
        source: { type: string };
        correctsMovementId?: string;
        usage?: { at: Timestamp; used: number; received: number };
        createdAt: Timestamp;
      };
      return {
        id: path.split('/').pop() ?? '',
        unit: m.unit,
        sourceType: m.source.type,
        correctsMovementId: m.correctsMovementId,
        usage:
          m.usage === undefined
            ? undefined
            : { atMs: ms(m.usage.at), used: m.usage.used, received: m.usage.received },
        createdAtMs: ms(m.createdAt),
      };
    });
    const entries = [...store.docs.entries()]
      .filter(([path]) => path.startsWith(`${COST}/costHistory/`))
      .map(([, data]) => {
        const e = data as { unitCostMinor: number; currency: 'USD'; at: Timestamp };
        return { unitCostMinor: e.unitCostMinor, currency: e.currency, atMs: ms(e.at) };
      });
    const plan = planItemAnalytics(ITEM, movements, entries, 'America/Toronto', 'USD');

    const liveCosts = Object.fromEntries(
      under('movementCosts').map(([path, data]) => {
        const { at, ...rest } = data as { at: Timestamp };
        return [path.split('/').pop() ?? '', { ...rest, atMs: ms(at) }];
      }),
    );
    expect(Object.fromEntries(plan.costs)).toEqual(liveCosts);
    const liveMonths = Object.fromEntries(
      under('usageMonths').map(([path, data]) => {
        const rest: Record<string, unknown> = { ...(data as Record<string, unknown>) };
        delete rest['updatedAt'];
        return [path.split('/').pop() ?? '', rest];
      }),
    );
    expect(Object.fromEntries(plan.months)).toEqual(liveMonths);
  });

  it('a correction of a change made before analytics counts unpriced', async () => {
    setCost(1250);
    const used = await adjust({ mode: 'delta', delta: -5 });
    store.docs.delete(`${base}/movementCosts/${used}`);
    await correct(used, -3);
    expect(month('2026-10')).toMatchObject({ used: 3, usedCostMinor: 6250, usedUnpriced: -2 });
  });
});
