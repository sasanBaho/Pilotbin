import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  addDays,
  eventDocSchema,
  itemDocSchema,
  overdueFromMs,
  purchaseOrderDocSchema,
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
  stockMovementDocSchema,
  zonedDayKey,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  createRaceUsers,
  seedRaceManagers,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig, TEST_RATE_LIMITS } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

/**
 * Restock, slice 2 over the wire (Phase 6, D-125): Mark as ordered (one, several as a group, an
 * item nobody reported), changing the arrival date (10 at most), receiving (partial, complete,
 * closing at 0, 20 at most, expectedQuantity), cancelling an order, deliveries not correctable,
 * archiving an item on order; and the races: parallel receives and completes, receive against
 * Update, overlapping orders, archive against order and receive; the integrity job and usage with
 * deliveries mixed in.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let racers: TestUser[];

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  racers = await createRaceUsers(6, 'orders-racer');
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
});

const A = `companies/${COMPANY_A}`;
const TZ = 'America/Toronto';
const DAY = 86_400_000;
const today = () => zonedDayKey(Date.now(), TZ);
/** A date a week ahead in the company's zone, and the instant it becomes overdue. */
const NEXT_WEEK = addDays(zonedDayKey(Date.now(), TZ), 7);
const codeOf = (res: CallResult) => res.body.error?.message;
const COLD_CALLS_TIMEOUT_MS = 60_000;

async function newItem(name = 'Cyan ink 700 ml', quantity = 2, minQuantity: number | null = null) {
  const res = await call(
    'createItem',
    {
      companyId: COMPANY_A,
      requestId: crypto.randomUUID(),
      item: {
        name,
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'each' },
        precision: 0,
        quantity,
        minQuantity,
        custom: {},
      },
    },
    actors.alice.idToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { id: string }).id;
}

async function reported(itemId: string, token: string = actors.bob.idToken): Promise<string> {
  const res = await call(
    'reportLowStock',
    { companyId: COMPANY_A, itemId, requestId: crypto.randomUUID() },
    token,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { purchaseRequestId: string }).purchaseRequestId;
}

const order = (
  target: Record<string, unknown>,
  extra: Record<string, unknown> = {},
  token: string = actors.alice.idToken,
  requestId: string = crypto.randomUUID(),
) =>
  call(
    'markOrdered',
    { companyId: COMPANY_A, requestId, target, expectedArrivalDate: NEXT_WEEK, ...extra },
    token,
  );
const lines = (...ids: string[]) => ({
  kind: 'requests',
  lines: ids.map((purchaseRequestId) => ({ purchaseRequestId })),
});

async function ordered(itemId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const rid = await reported(itemId);
  const res = await order(lines(rid), extra);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return rid;
}

const changeDate = (
  purchaseRequestId: string,
  date: string,
  extra: Record<string, unknown> = {},
  token: string = actors.alice.idToken,
) =>
  call(
    'updateExpectedArrival',
    {
      companyId: COMPANY_A,
      purchaseRequestId,
      requestId: crypto.randomUUID(),
      expectedArrivalDate: date,
      ...extra,
    },
    token,
  );

const receive = (
  purchaseRequestId: string,
  quantity: number,
  complete: boolean,
  extra: Record<string, unknown> = {},
  token: string = actors.bob.idToken,
  requestId: string = crypto.randomUUID(),
) =>
  call(
    'receiveItem',
    { companyId: COMPANY_A, purchaseRequestId, requestId, quantity, complete, ...extra },
    token,
  );

const adjust = (itemId: string, change: Record<string, unknown>, token = actors.bob.idToken) =>
  call(
    'adjustStock',
    { companyId: COMPANY_A, itemId, requestId: crypto.randomUUID(), ...change },
    token,
  );

async function adminRead(path: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}
async function adminList(path: string) {
  let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}
async function adminUpdate(path: string, data: Record<string, unknown>) {
  await asAdmin(env, async (db) => {
    await updateDoc(doc(db, path), data);
  });
}
const item = async (id: string) => itemDocSchema.parse(await adminRead(`${A}/items/${id}`));
const request = async (id: string) =>
  purchaseRequestDocSchema.parse(await adminRead(`${A}/purchaseRequests/${id}`));
const history = async (id: string) =>
  (await adminList(`${A}/purchaseRequests/${id}/history`)).map((e) => ({
    id: e.id,
    ...purchaseRequestHistoryDocSchema.parse(e.data),
  }));
const movements = async (itemId: string) =>
  (await adminList(`${A}/stockMovements`))
    .map((m) => ({ id: m.id, ...stockMovementDocSchema.parse(m.data) }))
    .filter((m) => m.itemId === itemId);
const audit = async (action: string) =>
  (await adminList(`${A}/auditLog`)).map((e) => e.data).filter((e) => e['action'] === action);
const events = async (type: string) =>
  (await adminList(`${A}/events`))
    .map((e) => ({ id: e.id, ...eventDocSchema.parse(e.data) }))
    .filter((e) => e.type === type);
const state = async () =>
  JSON.stringify(
    await Promise.all(
      ['items', 'purchaseRequests', 'purchaseOrders', 'stockMovements', 'auditLog', 'events'].map(
        (name) => adminList(`${A}/${name}`),
      ),
    ),
  );

async function supplier(name: string): Promise<string> {
  const res = await call(
    'createReferenceEntry',
    { companyId: COMPANY_A, requestId: crypto.randomUUID(), entry: { kind: 'supplier', name } },
    actors.alice.idToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { id: string }).id;
}

async function integrity() {
  const res = await call('probeIntegrityCheck', {}, actors.dave.idToken);
  expect(res.status).toBe(200);
  const result = res.body.result as { probe: string; mismatchesConfirmed: number };
  expect(result.probe).toBe(PROBE_MARKER);
  return result.mismatchesConfirmed;
}

describe('Mark as ordered (FR-PUR-02, FR-PUR-03, D-125)', () => {
  it('one report: ordered with the date; the item Ordered with overdueFrom, its updatedAt and version untouched; one audit entry and one event', async () => {
    const id = await newItem();
    const rid = await reported(id);
    const before = await item(id);
    const res = await order(lines(rid), { expectedArrivalTime: '14:30' });
    expect(res.body.result).toEqual({ purchaseRequestIds: [rid], orderId: null, applied: true });

    const made = await request(rid);
    const overdue = overdueFromMs(NEXT_WEEK, '14:30', TZ);
    expect(made).toMatchObject({
      status: 'ordered',
      orderedBy: actors.alice.uid,
      orderedByName: 'Alice Manager',
      expectedArrivalDate: NEXT_WEEK,
      expectedArrivalTime: '14:30',
      version: 2,
    });
    expect(made.overdueFrom?.toMillis()).toBe(overdue);
    expect((await history(rid)).map((e) => [e.id, e.fromStatus, e.toStatus])).toEqual([
      ['0001_reported', undefined, 'pending'],
      ['0002_ordered', 'pending', 'ordered'],
    ]);
    const after = await item(id);
    expect(after).toEqual({
      ...before,
      procurement: {
        state: 'ordered',
        requestId: rid,
        reportedAt: before.procurement.reportedAt,
        orderedAt: made.orderedAt,
        expectedArrivalDate: NEXT_WEEK,
        expectedArrivalTime: '14:30',
        overdueFrom: made.overdueFrom,
      },
    });
    expect((await audit('purchase_request.ordered')).map((e) => e['metadata'])).toEqual([
      {
        itemCount: 1,
        itemNames: 'Cyan ink 700 ml',
        expectedArrivalDate: NEXT_WEEK,
        expectedArrivalTime: '14:30',
      },
    ]);
    expect(
      (await events('request.ordered')).map((e) => [e.id, e.payload['overdueFromMs']]),
    ).toEqual([[`request_ordered_${rid}`, overdue]]);
    expect(await adminList(`${A}/purchaseOrders`)).toEqual([]);
  });

  it('three reports at once: one order group with the supplier; each request names it and keeps its own quantity', async () => {
    const vendor = await supplier('Northwind Paints');
    const ids = [await newItem('Ink A'), await newItem('Ink B'), await newItem('Ink C')];
    const rids: string[] = [];
    for (const id of ids) rids.push(await reported(id));
    const res = await order(
      {
        kind: 'requests',
        lines: rids.map((purchaseRequestId, i) => ({ purchaseRequestId, orderedQuantity: i + 4 })),
      },
      { supplierId: vendor },
    );
    const { orderId } = res.body.result as { orderId: string };
    expect(orderId).toMatch(/^[A-Za-z0-9]{20}$/);
    const group = purchaseOrderDocSchema.parse(await adminRead(`${A}/purchaseOrders/${orderId}`));
    expect(group).toMatchObject({
      requestIds: rids,
      itemCount: 3,
      supplierId: vendor,
      supplierName: 'Northwind Paints',
      expectedArrivalDate: NEXT_WEEK,
    });
    for (const [i, rid] of rids.entries()) {
      expect(await request(rid)).toMatchObject({
        orderId,
        orderedQuantity: i + 4,
        supplierName: 'Northwind Paints',
      });
    }
    const [entry] = await audit('purchase_request.ordered');
    expect(entry).toMatchObject({ targetType: 'purchase_order', targetId: orderId });
    expect(entry?.['metadata']).toMatchObject({
      itemCount: 3,
      itemNames: 'Ink A, Ink B, Ink C',
      supplierName: 'Northwind Paints',
    });
    expect(await events('request.ordered')).toHaveLength(3);
  });

  it('an item nobody reported is created already ordered; a second order for it is REQUEST_ALREADY_OPEN', async () => {
    const id = await newItem();
    const res = await order({ kind: 'item', itemId: id, orderedQuantity: 10 });
    const [rid] = (res.body.result as { purchaseRequestIds: [string] }).purchaseRequestIds;
    expect(await request(rid)).toMatchObject({
      status: 'ordered',
      requestedBy: actors.alice.uid,
      orderedQuantity: 10,
      version: 1,
    });
    expect((await history(rid)).map((e) => e.id)).toEqual(['0001_ordered']);
    expect((await item(id)).procurement).toMatchObject({ state: 'ordered', requestId: rid });
    expect((await item(id)).procurement.reportedAt).toBeUndefined();
    expect((await audit('purchase_request.ordered'))[0]?.['metadata']).toMatchObject({
      unreported: true,
    });
    const again = await order({ kind: 'item', itemId: id });
    expect(codeOf(again)).toBe('REQUEST_ALREADY_OPEN');
    expect(again.body.error?.details).toEqual({ purchaseRequestId: rid });
  });

  it('a retry with the same requestId returns the first result and writes nothing more', async () => {
    const id = await newItem();
    const other = await newItem('Paper');
    const rid = await reported(id);
    const requestId = crypto.randomUUID();
    await order(lines(rid), {}, undefined, requestId);
    const fromItemId = crypto.randomUUID();
    const first = await order({ kind: 'item', itemId: other }, {}, undefined, fromItemId);
    const before = await state();
    expect((await order(lines(rid), {}, undefined, requestId)).body.result).toEqual({
      purchaseRequestIds: [rid],
      orderId: null,
      applied: false,
    });
    expect(
      (await order({ kind: 'item', itemId: other }, {}, undefined, fromItemId)).body.result,
    ).toEqual({ ...(first.body.result as object), applied: false });
    expect(await state()).toBe(before);
  });

  it(
    'every refusal, all or nothing: nothing written',
    async () => {
      const vendor = await supplier('Old Supplier');
      await call(
        'archiveReferenceEntry',
        { companyId: COMPANY_A, kind: 'supplier', id: vendor },
        actors.alice.idToken,
      );
      const a = await reported(await newItem('A'));
      const b = await reported(await newItem('B'));
      await call(
        'rejectPurchaseRequest',
        { companyId: COMPANY_A, purchaseRequestId: b, requestId: crypto.randomUUID(), note: 'No.' },
        actors.alice.idToken,
      );
      const before = await state();
      const cases: Array<[string, () => Promise<CallResult>]> = [
        ['PERMISSION_DENIED', () => order(lines(a), {}, actors.bob.idToken)],
        ['PERMISSION_DENIED', () => order(lines(a), {}, actors.carol.idToken)],
        [
          'ARRIVAL_DATE_INVALID',
          () => order(lines(a), { expectedArrivalDate: addDays(today(), -1) }),
        ],
        [
          'ARRIVAL_DATE_INVALID',
          () => order(lines(a), { expectedArrivalDate: addDays(today(), 366) }),
        ],
        ['ENTRY_NOT_FOUND', () => order(lines(a), { supplierId: 'missingAAAAAAAAAAAA1' })],
        ['ENTRY_ARCHIVED', () => order(lines(a), { supplierId: vendor })],
        ['ENTRY_NOT_FOUND', () => order(lines(a, 'missingAAAAAAAAAAAA1'))],
        // One of the two is no longer pending: neither is ordered.
        ['REQUEST_NOT_PENDING', () => order(lines(a, b))],
        [
          'INVALID_INPUT',
          () =>
            order({ kind: 'requests', lines: [{ purchaseRequestId: a, orderedQuantity: 1.5 }] }),
        ],
        ['INVALID_INPUT', () => order(lines(a, a))],
        ['ENTRY_NOT_FOUND', () => order({ kind: 'item', itemId: 'missingAAAAAAAAAAAA1' })],
      ];
      for (const [code, run] of cases) expect(codeOf(await run()), code).toBe(code);
      expect(await state()).toBe(before);
      // Today is allowed, and so is a year from today.
      expect((await order(lines(a), { expectedArrivalDate: today() })).status).toBe(200);
    },
    COLD_CALLS_TIMEOUT_MS,
  );
});

describe('changing the arrival date (D-125)', () => {
  it('managers change it: the request, a history entry, only the item’s procurement, an audit entry and the event; the same date again changes nothing', async () => {
    const id = await newItem();
    const rid = await ordered(id, { expectedArrivalTime: '09:00' });
    const before = await item(id);
    const later = addDays(NEXT_WEEK, 3);
    const res = await changeDate(rid, later);
    expect(res.body.result).toEqual({ changed: true, applied: true });
    const changed = await request(rid);
    expect(changed).toMatchObject({
      expectedArrivalDate: later,
      arrivalChangeCount: 1,
      version: 3,
    });
    expect(changed.expectedArrivalTime).toBeUndefined();
    expect(changed.overdueFrom?.toMillis()).toBe(overdueFromMs(later, undefined, TZ));
    expect((await history(rid)).map((e) => e.id)).toEqual([
      '0001_reported',
      '0002_ordered',
      '0003_arrival_changed',
    ]);
    const after = await item(id);
    expect(after).toEqual({
      ...before,
      procurement: {
        ...before.procurement,
        expectedArrivalDate: later,
        overdueFrom: changed.overdueFrom,
        expectedArrivalTime: undefined,
      },
    });
    expect('expectedArrivalTime' in after.procurement).toBe(false);
    expect((await audit('purchase_request.arrival_changed'))[0]?.['metadata']).toMatchObject({
      fromDate: NEXT_WEEK,
      fromTime: '09:00',
      toDate: later,
      toTime: null,
      changeNumber: 1,
    });
    expect((await events('request.eta_changed')).map((e) => e.id)).toEqual([
      `request_eta_${rid}_3`,
    ]);

    const unchanged = await state();
    expect((await changeDate(rid, later)).body.result).toEqual({ changed: false, applied: true });
    expect(await state()).toBe(unchanged);
  });

  it('at most 10 changes: the 11th is ARRIVAL_CHANGE_LIMIT_REACHED; and every other refusal writes nothing', async () => {
    const id = await newItem();
    const rid = await ordered(id);
    const pending = await reported(await newItem('Pending'));
    await adminUpdate(`${A}/purchaseRequests/${rid}`, { arrivalChangeCount: 10 });
    const before = await state();
    expect(codeOf(await changeDate(rid, addDays(NEXT_WEEK, 1)))).toBe(
      'ARRIVAL_CHANGE_LIMIT_REACHED',
    );
    expect(codeOf(await changeDate(rid, addDays(NEXT_WEEK, 1), {}, actors.bob.idToken))).toBe(
      'PERMISSION_DENIED',
    );
    expect(codeOf(await changeDate(pending, NEXT_WEEK))).toBe('REQUEST_NOT_ORDERED');
    expect(codeOf(await changeDate(rid, addDays(today(), -2)))).toBe('ARRIVAL_DATE_INVALID');
    expect(await state()).toBe(before);
  });
});

describe('receiving (FR-PUR-04, D-125)', () => {
  it("a partial delivery: a delivery movement (usage received, the note on it only), the item's quantity and updatedAt but not its version, received so far", async () => {
    const id = await newItem('Cyan ink 700 ml', 2);
    const rid = await ordered(id);
    const before = await item(id);
    const res = await receive(rid, 6, false, { note: 'Box 1 of 2, a bit damp.' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const result = res.body.result as { movementId: string };
    expect(res.body.result).toMatchObject({
      applied: true,
      quantity: 8,
      receivedQuantity: 6,
      status: 'ordered',
    });
    const [delivery] = await movements(id).then((all) =>
      all.filter((m) => m.source.type === 'delivery'),
    );
    expect(delivery).toMatchObject({
      id: result.movementId,
      source: { type: 'delivery', refId: rid },
      delta: 6,
      previousQuantity: 2,
      newQuantity: 8,
      performedBy: actors.bob.uid,
      note: 'Box 1 of 2, a bit damp.',
      usage: expect.objectContaining({ used: 0, received: 6 }) as unknown,
    });
    const after = await item(id);
    expect(after.quantity).toBe(8);
    expect(after.version).toBe(before.version);
    expect(after.updatedAt.toMillis()).toBeGreaterThan(before.updatedAt.toMillis());
    expect(after.updatedBy).toBe(actors.bob.uid);
    expect(after.procurement).toMatchObject({ state: 'ordered', receivedSoFar: 6 });
    expect(await request(rid)).toMatchObject({
      receivedQuantity: 6,
      receiptCount: 1,
      status: 'ordered',
    });
    expect((await history(rid)).at(-1)).toMatchObject({ id: '0003_received_partial', quantity: 6 });
    expect((await audit('purchase_request.received'))[0]?.['metadata']).toEqual({
      itemId: id,
      itemName: 'Cyan ink 700 ml',
      quantity: 6,
      unit: 'each',
      complete: false,
      receivedQuantity: 6,
    });
    expect((await events('request.received')).map((e) => e.id)).toEqual([
      `request_received_${rid}_3`,
    ]);
    // A delivery adds stock, so it never writes the low-stock event (FR-LOW-04).
    expect(await events('item.low_stock')).toEqual([]);
    expect(
      JSON.stringify([await adminList(`${A}/auditLog`), await adminList(`${A}/events`)]),
    ).not.toContain('damp');
  });

  it('complete: received, procurement cleared; a second complete is REQUEST_NOT_ORDERED; more than ordered is fine', async () => {
    const id = await newItem();
    const rid = await ordered(id);
    expect((await receive(rid, 4, false)).status).toBe(200);
    expect((await receive(rid, 9, true)).body.result).toMatchObject({
      status: 'received',
      receivedQuantity: 13,
      quantity: 15,
    });
    expect(await request(rid)).toMatchObject({
      status: 'received',
      closeReason: 'received',
      closedBy: actors.bob.uid,
      receiptCount: 2,
    });
    expect((await item(id)).procurement).toEqual({ state: 'none' });
    const before = await state();
    expect(codeOf(await receive(rid, 1, true))).toBe('REQUEST_NOT_ORDERED');
    expect(await state()).toBe(before);
  });

  it('quantity 0 closes an order that has received something, without a movement; not one that has not', async () => {
    const id = await newItem();
    const rid = await ordered(id);
    expect(codeOf(await receive(rid, 0, true))).toBe('INVALID_INPUT');
    await receive(rid, 3, false);
    const count = (await movements(id)).length;
    const before = await item(id);
    expect(codeOf(await receive(rid, 0, false))).toBe('INVALID_INPUT');
    expect((await receive(rid, 0, true)).body.result).toMatchObject({
      movementId: null,
      status: 'received',
      quantity: 5,
    });
    expect(await movements(id)).toHaveLength(count);
    const after = await item(id);
    expect(after).toEqual({ ...before, procurement: { state: 'none' } });
  });

  it('the 20th delivery must complete the order (RECEIPT_LIMIT_REACHED for a partial one)', async () => {
    const id = await newItem();
    const rid = await ordered(id);
    await receive(rid, 1, false);
    await adminUpdate(`${A}/purchaseRequests/${rid}`, { receiptCount: 19 });
    const before = await state();
    expect(codeOf(await receive(rid, 1, false))).toBe('RECEIPT_LIMIT_REACHED');
    expect(await state()).toBe(before);
    expect((await receive(rid, 1, true)).status).toBe(200);
    expect(await request(rid)).toMatchObject({ receiptCount: 20, status: 'received' });
  });

  it('expectedQuantity: QUANTITY_CHANGED when the stock moved meanwhile; accepted when it matches', async () => {
    const id = await newItem('Ink', 2);
    const rid = await ordered(id);
    await adjust(id, { mode: 'delta', delta: -1 });
    const before = await state();
    expect(codeOf(await receive(rid, 5, false, { expectedQuantity: 2 }))).toBe('QUANTITY_CHANGED');
    expect(await state()).toBe(before);
    expect((await receive(rid, 5, false, { expectedQuantity: 1 })).body.result).toMatchObject({
      quantity: 6,
    });
  });

  it(
    'other refusals write nothing; a retry returns the delivery and writes nothing more',
    async () => {
      const id = await newItem();
      const rid = await ordered(id);
      const pending = await reported(await newItem('Pending'));
      const before = await state();
      const cases: Array<[string, () => Promise<CallResult>]> = [
        ['REQUEST_NOT_ORDERED', () => receive(pending, 1, false)],
        ['INVALID_INPUT', () => receive(rid, 1.5, false)],
        ['INVALID_INPUT', () => receive(rid, -1, false)],
        ['PERMISSION_DENIED', () => receive(rid, 1, false, {}, actors.carol.idToken)],
        ['PERMISSION_DENIED', () => receive(rid, 1, false, {}, actors.eve.idToken)],
        ['ENTRY_NOT_FOUND', () => receive('missingAAAAAAAAAAAA1', 1, false)],
      ];
      for (const [code, run] of cases) expect(codeOf(await run()), code).toBe(code);
      expect(await state()).toBe(before);

      const requestId = crypto.randomUUID();
      const first = await receive(rid, 2, false, {}, undefined, requestId);
      const after = await state();
      expect((await receive(rid, 2, false, {}, undefined, requestId)).body.result).toEqual({
        ...(first.body.result as object),
        applied: false,
      });
      expect(await state()).toBe(after);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it("a delivery never answers a count check (D-093): the item's confirm fields stay", async () => {
    const id = await newItem();
    const rid = await ordered(id);
    const sent = await call(
      'sendConfirmRequest',
      {
        companyId: COMPANY_A,
        requestId: crypto.randomUUID(),
        scope: { kind: 'items', itemIds: [id] },
        audience: { kind: 'everyone' },
        message: 'Please confirm.',
      },
      actors.alice.idToken,
    );
    const checkId = (sent.body.result as { confirmRequestId: string }).confirmRequestId;
    await receive(rid, 3, true);
    expect(await item(id)).toMatchObject({ pendingConfirm: true, confirmRequestId: checkId });
  });

  it('a delivery is DELIVERY_NOT_CORRECTABLE: Update fixes the quantity', async () => {
    const id = await newItem();
    const rid = await ordered(id);
    const res = await receive(rid, 4, false);
    const before = await state();
    const corrected = await call(
      'correctMovement',
      {
        companyId: COMPANY_A,
        movementId: (res.body.result as { movementId: string }).movementId,
        requestId: crypto.randomUUID(),
        intendedDelta: 3,
        note: 'Was 3.',
      },
      actors.alice.idToken,
    );
    expect(codeOf(corrected)).toBe('DELIVERY_NOT_CORRECTABLE');
    expect(await state()).toBe(before);
  });
});

describe('cancelling an order, and archiving (FR-PUR-06, D-125)', () => {
  it("a manager cancels an order with a reason: cancelled, procurement cleared, the deliveries so far stay in stock; the reporter can't", async () => {
    const id = await newItem('Ink', 2);
    const rid = await ordered(id);
    await receive(rid, 3, false);
    expect(
      codeOf(
        await call(
          'cancelPurchaseRequest',
          { companyId: COMPANY_A, purchaseRequestId: rid, requestId: crypto.randomUUID() },
          actors.bob.idToken,
        ),
      ),
    ).toBe('PERMISSION_DENIED');
    const res = await call(
      'cancelPurchaseRequest',
      {
        companyId: COMPANY_A,
        purchaseRequestId: rid,
        requestId: crypto.randomUUID(),
        note: 'The supplier is out of stock.',
      },
      actors.alice.idToken,
    );
    expect(res.body.result).toEqual({
      status: 'cancelled',
      closeReason: 'cancelled',
      applied: true,
    });
    expect(await request(rid)).toMatchObject({
      status: 'cancelled',
      closeReason: 'cancelled',
      decisionNote: 'The supplier is out of stock.',
      receivedQuantity: 3,
    });
    expect((await history(rid)).at(-1)).toMatchObject({
      type: 'cancelled',
      fromStatus: 'ordered',
      toStatus: 'cancelled',
    });
    expect(await item(id)).toMatchObject({ quantity: 5, procurement: { state: 'none' } });
    const entry = (await audit('purchase_request.cancelled'))[0];
    expect(entry?.['metadata']).toMatchObject({
      order: true,
      receivedQuantity: 3,
      reasonGiven: true,
    });
    expect(JSON.stringify(entry)).not.toContain('out of stock');
  });

  it('an item on order is not archived (ITEM_ON_ORDER, nothing written); once received, it is', async () => {
    const id = await newItem();
    const rid = await ordered(id);
    const before = await state();
    expect(
      codeOf(await call('archiveItem', { companyId: COMPANY_A, id }, actors.alice.idToken)),
    ).toBe('ITEM_ON_ORDER');
    expect(await state()).toBe(before);
    await receive(rid, 1, true);
    expect(
      (await call('archiveItem', { companyId: COMPANY_A, id }, actors.alice.idToken)).body.result,
    ).toEqual({ changed: true });
  });
});

describe('access modes and limits (slice 2)', () => {
  it(
    'a read-only company and a deactivated one refuse ordering, date changes and receiving',
    async () => {
      const id = await newItem();
      const rid = await ordered(id);
      const other = await reported(await newItem('Other'));
      const calls = () => [
        order(lines(other)),
        changeDate(rid, addDays(NEXT_WEEK, 1)),
        receive(rid, 1, false),
      ];
      await seedSubscription(env, COMPANY_A, {
        status: 'trial_expired',
        trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
      });
      let before = await state();
      for (const res of await Promise.all(calls()))
        expect(codeOf(res)).toBe('ENTITLEMENT_READ_ONLY');
      expect(await state()).toBe(before);
      await seedSubscription(env, COMPANY_A);
      await adminUpdate(A, {
        status: 'deactivated',
        deactivation: { by: actors.alice.uid, at: Timestamp.now() },
      });
      before = await state();
      for (const res of await Promise.all(calls()))
        expect(codeOf(res)).toBe('ENTITLEMENT_READ_ONLY');
      expect(await state()).toBe(before);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it('receiveItem counts against its own per-user hourly limit', async () => {
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, receiveItemPerHourPerUser: 1 } },
    });
    const rid = await ordered(await newItem());
    expect((await receive(rid, 1, false)).status).toBe(200);
    expect(codeOf(await receive(rid, 1, false))).toBe('RATE_LIMITED');
    expect((await receive(rid, 1, false, {}, actors.alice.idToken)).status).toBe(200);
  });
});

describe('races (D-125 §8)', () => {
  beforeEach(async () => {
    await seedRaceManagers(env, COMPANY_A, racers);
  });

  /** One call, retried with the same requestId when its transaction gave up (INTERNAL). */
  async function settled(run: (requestId: string) => Promise<CallResult>): Promise<CallResult> {
    const requestId = crypto.randomUUID();
    let res = await run(requestId);
    for (let i = 0; i < 3 && codeOf(res) === 'INTERNAL'; i += 1) res = await run(requestId);
    return res;
  }

  it(
    'five partial deliveries at once, then two completes: every quantity exact, one complete, one REQUEST_NOT_ORDERED',
    async () => {
      const id = await newItem('Ink', 2);
      const rid = await ordered(id);
      const partials = await Promise.all(
        racers
          .slice(0, 5)
          .map((r, i) =>
            settled((requestId) => receive(rid, i + 1, false, {}, r.idToken, requestId)),
          ),
      );
      expect(partials.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      expect(await request(rid)).toMatchObject({ receivedQuantity: 15, receiptCount: 5 });
      expect((await item(id)).quantity).toBe(17);
      const completes = await Promise.all(
        racers
          .slice(0, 2)
          .map((r) => settled((requestId) => receive(rid, 2, true, {}, r.idToken, requestId))),
      );
      expect(completes.filter((r) => r.status === 200)).toHaveLength(1);
      expect(completes.filter((r) => r.status !== 200).map(codeOf)).toEqual([
        'REQUEST_NOT_ORDERED',
      ]);
      expect((await item(id)).quantity).toBe(19);
      expect(await request(rid)).toMatchObject({
        receivedQuantity: 17,
        receiptCount: 6,
        status: 'received',
      });
      expect((await movements(id)).filter((m) => m.source.type === 'delivery')).toHaveLength(6);
      expect((await history(rid)).filter((e) => e.type === 'received_complete')).toHaveLength(1);
      expect(await integrity()).toBe(0);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'a delivery against an Update: both apply, the movement chain is unbroken, no drift',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        const id = await newItem(`Round ${String(round)}`, 10);
        const rid = await ordered(id);
        const [received, used] = await Promise.all([
          settled((requestId) => receive(rid, 5, false, {}, racers[0]?.idToken, requestId)),
          adjust(id, { mode: 'delta', delta: -3 }, racers[1]?.idToken),
        ]);
        expect([received.status, used.status]).toEqual([200, 200]);
        expect((await item(id)).quantity).toBe(12);
        const chain = (await movements(id)).sort(
          (a, b) => a.createdAt.toMillis() - b.createdAt.toMillis(),
        );
        for (let i = 1; i < chain.length; i += 1) {
          expect(chain[i]?.previousQuantity).toBe(chain[i - 1]?.newQuantity);
        }
      }
      expect(await integrity()).toBe(0);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'two managers order overlapping reports at once: one succeeds, the other writes nothing; no request is in two orders',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        const rids: string[] = [];
        for (let i = 0; i < 3; i += 1)
          rids.push(await reported(await newItem(`R${String(round)}-${String(i)}`)));
        const [one, two] = await Promise.all([
          settled((requestId) =>
            order(lines(rids[0] ?? '', rids[1] ?? ''), {}, racers[0]?.idToken, requestId),
          ),
          settled((requestId) =>
            order(lines(rids[1] ?? '', rids[2] ?? ''), {}, racers[1]?.idToken, requestId),
          ),
        ]);
        expect([one, two].filter((r) => r.status === 200)).toHaveLength(1);
        expect([one, two].filter((r) => r.status !== 200).map(codeOf)).toEqual([
          'REQUEST_NOT_PENDING',
        ]);
        const winner = (one.status === 200 ? one : two).body.result as { orderId: string };
        const statuses = await Promise.all(rids.map(async (rid) => (await request(rid)).status));
        expect(statuses.filter((s) => s === 'ordered')).toHaveLength(2);
        const orderIds = await Promise.all(rids.map(async (rid) => (await request(rid)).orderId));
        expect(orderIds.filter((o) => o !== undefined)).toEqual([winner.orderId, winner.orderId]);
      }
      expect(await adminList(`${A}/purchaseOrders`)).toHaveLength(3);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'archiving against ordering and against the last delivery: never an archived item with an open request',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        const id = await newItem(`Order race ${String(round)}`);
        const rid = await reported(id);
        const [made, archived] = await Promise.all([
          settled((requestId) => order(lines(rid), {}, racers[0]?.idToken, requestId)),
          call('archiveItem', { companyId: COMPANY_A, id }, racers[1]?.idToken),
        ]);
        if (archived.status === 200) {
          expect(codeOf(made)).toBe('REQUEST_NOT_PENDING');
          expect(await request(rid)).toMatchObject({
            status: 'cancelled',
            closeReason: 'item_archived',
          });
        } else {
          expect(codeOf(archived)).toBe('ITEM_ON_ORDER');
          expect(made.status).toBe(200);
        }

        const other = await newItem(`Receive race ${String(round)}`);
        const orderRid = await ordered(other);
        const [got, gone] = await Promise.all([
          settled((requestId) => receive(orderRid, 1, true, {}, racers[2]?.idToken, requestId)),
          call('archiveItem', { companyId: COMPANY_A, id: other }, racers[3]?.idToken),
        ]);
        expect(got.status).toBe(200);
        if (gone.status === 200) expect((await request(orderRid)).status).toBe('received');
        else expect(codeOf(gone)).toBe('ITEM_ON_ORDER');
      }
      for (const entry of await adminList(`${A}/items`)) {
        const parsed = itemDocSchema.parse(entry.data);
        if (parsed.status === 'archived') expect(parsed.procurement).toEqual({ state: 'none' });
      }
      const open = (await adminList(`${A}/purchaseRequests`)).filter(
        (r) => r.data['status'] === 'pending' || r.data['status'] === 'ordered',
      );
      for (const r of open) {
        expect((await item(String(r.data['itemId']))).status).toBe('active');
      }
    },
    RACE_TIMEOUT_MS,
  );
});

describe('the integrity job and usage with deliveries mixed in (D-092, D-101)', () => {
  it('no drift after deliveries, Updates, a close without stock, a cancelled order and an archive', async () => {
    const a = await newItem('Integrity A', 10);
    const b = await newItem('Integrity B', 4);
    const ra = await ordered(a);
    const rb = await ordered(b);
    await receive(ra, 6, false);
    await adjust(a, { mode: 'set', quantity: 12 });
    await receive(ra, 0, true);
    await receive(rb, 2, false);
    await call(
      'cancelPurchaseRequest',
      { companyId: COMPANY_A, purchaseRequestId: rb, requestId: crypto.randomUUID() },
      actors.alice.idToken,
    );
    await call('archiveItem', { companyId: COMPANY_A, id: b }, actors.alice.idToken);
    expect(await integrity()).toBe(0);
  });

  it('usage analytics (D-195): a delivery counts as received in its month, at the unit cost then', async () => {
    const id = await newItem('Analytics', 5);
    const rid = await ordered(id);
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `${A}/itemCosts/${id}`), {
        unitCostMinor: 250,
        updatedAt: Timestamp.now(),
        updatedBy: actors.alice.uid,
        version: 1,
      });
    });
    const res = await receive(rid, 4, true);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const movementId = (res.body.result as { movementId: string }).movementId;
    expect(await adminRead(`${A}/movementCosts/${movementId}`)).toMatchObject({
      itemId: id,
      unitCostMinor: 250,
      usedCostMinor: 0,
      receivedCostMinor: 1000,
    });
    const months = (await adminList(`${A}/usageMonths`)).filter((m) => m.data['itemId'] === id);
    expect(months).toHaveLength(1);
    expect(months[0]?.data).toMatchObject({
      used: 0,
      received: 4,
      receivedCostMinor: 1000,
      usedUnpriced: 0,
    });
  });

  it('usage: deliveries count as Received, never as Used or counted', async () => {
    const id = await newItem('Usage', 20);
    const rid = await ordered(id);
    await adjust(id, { mode: 'delta', delta: -2 });
    await receive(rid, 6, false);
    await adjust(id, { mode: 'delta', delta: 4 });
    await receive(rid, 1, true);
    const sums = { used: 0, received: 0, countedLower: 0, countedHigher: 0 };
    for (const m of await movements(id)) {
      for (const key of Object.keys(sums) as Array<keyof typeof sums>)
        sums[key] += m.usage?.[key] ?? 0;
    }
    expect(sums).toEqual({ used: 2, received: 11, countedLower: 0, countedHigher: 0 });
  });
});
