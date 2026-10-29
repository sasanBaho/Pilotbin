import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  eventDocSchema,
  itemDocSchema,
  purchaseRequestDocSchema,
  purchaseRequestHistoryDocSchema,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  createActors,
  createRaceUsers,
  seedMember,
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
 * Restock, slice 1 over the wire (Phase 6, D-125): reporting low stock, following up (anyone,
 * one shared throttle), withdrawing, Don't order, and archiving, with every refusal, the
 * per-user limits, read-only and deactivated companies, and the races (ten reports for one item,
 * follow-ups at the same moment, archive against report, withdraw against Don't order).
 */
let env: RulesTestEnvironment;
let actors: Actors;
let racers: TestUser[];
/** A second employee of A (Frank), who neither reported nor manages. */
let frank: TestUser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  racers = await createRaceUsers(10, 'restock-racer');
  [frank] = (await createRaceUsers(1, 'restock-frank')) as [TestUser];
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await asAdmin(env, async (db) => {
    await seedMember(db, COMPANY_A, frank, 'Frank Employee', 'employee');
  });
});

const A = `companies/${COMPANY_A}`;
const DAY = 86_400_000;
const NOTE = 'Last two boxes on the shelf; the print shop needs more by Friday.';
const REASON = 'Discontinued by the supplier; we switch to the 1 L cans.';
const codeOf = (res: CallResult) => res.body.error?.message;
const detailsOf = (res: CallResult) => res.body.error?.details;
/** For the tests that make the first call of several functions (cold workers, as D-110). */
const COLD_CALLS_TIMEOUT_MS = 60_000;

async function newItem(name = 'Cyan ink 700 ml', precision = 0): Promise<string> {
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
        unit: precision === 0 ? { label: 'each' } : { label: 'kg' },
        precision,
        quantity: 2,
        minQuantity: null,
        custom: {},
      },
    },
    actors.alice.idToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { id: string }).id;
}

const report = (
  itemId: string,
  token: string = actors.bob.idToken,
  extra: Record<string, unknown> = {},
  requestId: string = crypto.randomUUID(),
) => call('reportLowStock', { companyId: COMPANY_A, itemId, requestId, ...extra }, token);

async function reported(itemId: string, token: string = actors.bob.idToken): Promise<string> {
  const res = await report(itemId, token, { suggestedQuantity: 6, note: NOTE });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { purchaseRequestId: string }).purchaseRequestId;
}

const followUp = (
  purchaseRequestId: string,
  token: string,
  requestId: string = crypto.randomUUID(),
) => call('sendFollowUp', { companyId: COMPANY_A, purchaseRequestId, requestId }, token);

const cancel = (
  purchaseRequestId: string,
  token: string,
  extra: Record<string, unknown> = {},
  requestId: string = crypto.randomUUID(),
) =>
  call(
    'cancelPurchaseRequest',
    { companyId: COMPANY_A, purchaseRequestId, requestId, ...extra },
    token,
  );

const reject = (
  purchaseRequestId: string,
  token: string = actors.alice.idToken,
  extra: Record<string, unknown> = { note: REASON },
  requestId: string = crypto.randomUUID(),
) =>
  call(
    'rejectPurchaseRequest',
    { companyId: COMPANY_A, purchaseRequestId, requestId, ...extra },
    token,
  );

const archive = (itemId: string) =>
  call('archiveItem', { companyId: COMPANY_A, id: itemId }, actors.alice.idToken);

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
const restockAudit = async () =>
  (await adminList(`${A}/auditLog`))
    .map((e) => e.data)
    .filter((e) => String(e['action']).startsWith('purchase_request.'));
const restockEvents = async () =>
  (await adminList(`${A}/events`))
    .map((e) => ({ id: e.id, ...eventDocSchema.parse(e.data) }))
    .filter((e) => e.type.startsWith('request.'));
/** Everything a restock call could write, to prove a refusal wrote nothing. */
const state = async () =>
  JSON.stringify(
    await Promise.all(
      ['items', 'purchaseRequests', 'auditLog', 'events'].map((name) => adminList(`${A}/${name}`)),
    ),
  );
const historyCount = async () => {
  let total = 0;
  for (const r of await adminList(`${A}/purchaseRequests`)) {
    total += (await adminList(`${A}/purchaseRequests/${r.id}/history`)).length;
  }
  return total;
};

/** Moves a report's clock back, as if made `days` ago (the follow-up throttle reads it). */
async function ageReport(rid: string, days: number) {
  await adminUpdate(`${A}/purchaseRequests/${rid}`, {
    createdAt: Timestamp.fromMillis(Date.now() - days * DAY),
  });
}
async function ageLastFollowUp(rid: string, days: number) {
  await adminUpdate(`${A}/purchaseRequests/${rid}`, {
    lastFollowUpAt: Timestamp.fromMillis(Date.now() - days * DAY),
  });
}

/** Makes a pending report an order, as slice 2's Mark as ordered will. */
async function seedOrdered(itemId: string, rid: string) {
  const at = Timestamp.now();
  const overdueFrom = Timestamp.fromMillis(Date.now() + 7 * DAY);
  await adminUpdate(`${A}/purchaseRequests/${rid}`, {
    status: 'ordered',
    orderedBy: actors.alice.uid,
    orderedByName: 'Alice Manager',
    orderedAt: at,
    expectedArrivalDate: '2030-01-07',
    overdueFrom,
    version: 2,
  });
  await adminUpdate(`${A}/items/${itemId}`, {
    procurement: {
      state: 'ordered',
      requestId: rid,
      reportedAt: at,
      orderedAt: at,
      expectedArrivalDate: '2030-01-07',
      overdueFrom,
    },
  });
}

describe('reporting low stock (FR-LOW-02, D-125)', () => {
  it("an employee reports: the request, its first history entry, only the item's procurement (updatedAt and version untouched), an audit entry and one event, never the note", async () => {
    const id = await newItem();
    const before = await item(id);
    const res = await report(id, actors.bob.idToken, { suggestedQuantity: 6, note: NOTE });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { purchaseRequestId: rid, created } = res.body.result as {
      purchaseRequestId: string;
      created: boolean;
    };
    expect(created).toBe(true);
    expect(rid).toMatch(/^[A-Za-z0-9]{20}$/);

    const made = await request(rid);
    expect(made).toMatchObject({
      itemId: id,
      itemName: 'Cyan ink 700 ml',
      unit: 'each',
      precision: 0,
      status: 'pending',
      requestedBy: actors.bob.uid,
      requestedByName: 'Bob Employee',
      suggestedQuantity: 6,
      note: NOTE,
      followUpCount: 0,
      arrivalChangeCount: 0,
      receivedQuantity: 0,
      receiptCount: 0,
      version: 1,
    });
    expect(await history(rid)).toEqual([
      expect.objectContaining({
        id: '0001_reported',
        type: 'reported',
        actorUid: actors.bob.uid,
        actorName: 'Bob Employee',
        toStatus: 'pending',
        quantity: 6,
      }),
    ]);
    // Only procurement: updatedAt, updatedBy and version as they were (D-125).
    const after = await item(id);
    expect(after).toEqual({
      ...before,
      procurement: { state: 'reported', requestId: rid, reportedAt: made.createdAt },
    });

    expect(await restockAudit()).toEqual([
      expect.objectContaining({
        action: 'purchase_request.reported',
        actorUid: actors.bob.uid,
        targetType: 'purchase_request',
        targetId: rid,
        metadata: { itemId: id, itemName: 'Cyan ink 700 ml', suggestedQuantity: 6, unit: 'each' },
      }),
    ]);
    const events = await restockEvents();
    expect(events.map((e) => [e.id, e.type, e.payload])).toEqual([
      [
        `request_created_${rid}`,
        'request.created',
        {
          purchaseRequestId: rid,
          itemId: id,
          itemName: 'Cyan ink 700 ml',
          requestedBy: actors.bob.uid,
        },
      ],
    ]);
    const elsewhere = JSON.stringify([await restockAudit(), events, await history(rid)]);
    expect(elsewhere).not.toContain('shelf');
  });

  it('a retry with the same requestId returns the same report and writes nothing more; for another item it is INVALID_INPUT', async () => {
    const id = await newItem();
    const other = await newItem('Magenta ink 700 ml');
    const requestId = crypto.randomUUID();
    const first = await report(id, actors.bob.idToken, {}, requestId);
    const before = await state();
    const again = await report(id, actors.bob.idToken, {}, requestId);
    expect(again.body.result).toEqual({ ...(first.body.result as object), created: false });
    expect(codeOf(await report(other, actors.bob.idToken, {}, requestId))).toBe('INVALID_INPUT');
    expect(await state()).toBe(before);
  });

  it('a second report is REQUEST_ALREADY_OPEN, naming the open one, and writes nothing', async () => {
    const id = await newItem();
    const rid = await reported(id);
    const before = await state();
    for (const token of [actors.alice.idToken, actors.bob.idToken, frank.idToken]) {
      const res = await report(id, token);
      expect(codeOf(res)).toBe('REQUEST_ALREADY_OPEN');
      expect(detailsOf(res)).toEqual({ purchaseRequestId: rid });
    }
    expect(await state()).toBe(before);
  });

  it(
    'every refusal, by code, nothing written',
    async () => {
      const id = await newItem();
      const archived = await newItem('Old ink');
      await archive(archived);
      const before = await state();
      const cases: Array<[string, () => Promise<CallResult>]> = [
        ['ENTRY_NOT_FOUND', () => report('missingAAAAAAAAAAAA1')],
        ['ITEM_ARCHIVED', () => report(archived)],
        // The item counts in whole units: 1.5 doesn't fit it.
        ['INVALID_INPUT', () => report(id, undefined, { suggestedQuantity: 1.5 })],
        ['INVALID_INPUT', () => report(id, undefined, { suggestedQuantity: 0 })],
        ['INVALID_INPUT', () => report(id, undefined, { note: 'x'.repeat(201) })],
        ['INVALID_INPUT', () => report(id, undefined, { note: '   ' })],
        ['INVALID_INPUT', () => report(id, undefined, { requestedBy: actors.alice.uid })],
        ['PERMISSION_DENIED', () => report(id, actors.carol.idToken)],
        ['PERMISSION_DENIED', () => report(id, actors.dave.idToken)],
        ['PERMISSION_DENIED', () => report(id, actors.eve.idToken)],
        [
          'UNAUTHENTICATED',
          () =>
            call('reportLowStock', {
              companyId: COMPANY_A,
              itemId: id,
              requestId: crypto.randomUUID(),
            }),
        ],
      ];
      for (const [code, run] of cases) expect(codeOf(await run()), code).toBe(code);
      expect(await state()).toBe(before);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it('a quantity with the decimals the item allows is kept as sent', async () => {
    const id = await newItem('Pigment', 3);
    const res = await report(id, actors.bob.idToken, { suggestedQuantity: 2.125 });
    const rid = (res.body.result as { purchaseRequestId: string }).purchaseRequestId;
    expect((await request(rid)).suggestedQuantity).toBe(2.125);
  });

  it('editing a reported item keeps its procurement (updateItem writes only what changed)', async () => {
    const id = await newItem();
    const rid = await reported(id);
    const before = await item(id);
    const res = await call(
      'updateItem',
      {
        companyId: COMPANY_A,
        id,
        expectedVersion: before.version,
        changes: { name: 'Cyan ink 1 L' },
      },
      actors.alice.idToken,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await item(id);
    expect(after.procurement).toEqual(before.procurement);
    expect(after.procurement.requestId).toBe(rid);
    expect(after.version).toBe(before.version + 1);
    // The report keeps the name it was made with (a snapshot).
    expect((await request(rid)).itemName).toBe('Cyan ink 700 ml');
  });

  it('once a report is closed, the item can be reported again at once', async () => {
    const id = await newItem();
    const first = await reported(id);
    expect((await cancel(first, actors.bob.idToken)).status).toBe(200);
    const second = await reported(id, actors.alice.idToken);
    expect(second).not.toBe(first);
    expect((await item(id)).procurement).toMatchObject({ state: 'reported', requestId: second });
  });

  it('a pointer to a report that is gone never blocks a new one (it is replaced)', async () => {
    const id = await newItem();
    await adminUpdate(`${A}/items/${id}`, {
      procurement: {
        state: 'reported',
        requestId: 'goneAAAAAAAAAAAAAAA1',
        reportedAt: Timestamp.now(),
      },
    });
    const rid = await reported(id);
    expect((await item(id)).procurement.requestId).toBe(rid);
  });
});

describe('follow-ups (FR-LOW-03 as amended by D-125: anyone, one shared throttle)', () => {
  it('too soon: FOLLOW_UP_TOO_SOON with when it becomes possible, nothing written', async () => {
    const rid = await reported(await newItem());
    const made = await request(rid);
    const before = await state();
    const res = await followUp(rid, actors.bob.idToken);
    expect(codeOf(res)).toBe('FOLLOW_UP_TOO_SOON');
    // Settings: 1 day before the first.
    expect(detailsOf(res)).toEqual({ availableAtMs: made.createdAt.toMillis() + DAY });
    expect(await state()).toBe(before);
  });

  it("a non-reporter's follow-up is allowed and counts in the same limit: history and audit say who; the item isn't written", async () => {
    const id = await newItem();
    const rid = await reported(id);
    await ageReport(rid, 2);
    const itemBefore = await item(id);

    const res = await followUp(rid, frank.idToken);
    expect(res.body.result).toEqual({ followUpNumber: 1, applied: true });
    const after = await request(rid);
    expect(after).toMatchObject({ followUpCount: 1, lastFollowUpBy: frank.uid, version: 2 });
    expect(await item(id)).toEqual(itemBefore);
    expect((await history(rid)).map((e) => [e.id, e.type, e.actorUid, e.followUpNumber])).toEqual([
      ['0001_reported', 'reported', actors.bob.uid, undefined],
      ['0002_follow_up', 'follow_up', frank.uid, 1],
    ]);
    const followed = (await restockAudit()).find(
      (e) => e['action'] === 'purchase_request.follow_up',
    );
    expect(followed).toMatchObject({
      action: 'purchase_request.follow_up',
      actorUid: frank.uid,
      metadata: {
        itemId: id,
        itemName: 'Cyan ink 700 ml',
        followUpNumber: 1,
        maxPerRequest: 5,
        reporter: false,
      },
    });
    expect((await restockEvents()).map((e) => e.id)).toContain(`request_follow_up_${rid}_1`);

    // The reporter now waits a day from Frank's follow-up: the limit is the report's, not each person's.
    const reporter = await followUp(rid, actors.bob.idToken);
    expect(codeOf(reporter)).toBe('FOLLOW_UP_TOO_SOON');
    expect(detailsOf(reporter)).toEqual({
      availableAtMs: (after.lastFollowUpAt?.toMillis() ?? 0) + DAY,
    });
  });

  it('a retry of a follow-up returns its number and writes nothing more', async () => {
    const rid = await reported(await newItem());
    await ageReport(rid, 2);
    const requestId = crypto.randomUUID();
    expect((await followUp(rid, actors.alice.idToken, requestId)).body.result).toEqual({
      followUpNumber: 1,
      applied: true,
    });
    const before = await state();
    expect((await followUp(rid, actors.alice.idToken, requestId)).body.result).toEqual({
      followUpNumber: 1,
      applied: false,
    });
    expect(await state()).toBe(before);
  });

  it('the company limits: FOLLOW_UP_LIMIT_REACHED at the most per report; FOLLOW_UPS_OFF at 0', async () => {
    await adminUpdate(A, {
      'settings.followUp': { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 2 },
    });
    const rid = await reported(await newItem());
    await ageReport(rid, 5);
    expect((await followUp(rid, actors.bob.idToken)).status).toBe(200);
    await ageLastFollowUp(rid, 2);
    expect((await followUp(rid, frank.idToken)).body.result).toMatchObject({ followUpNumber: 2 });
    await ageLastFollowUp(rid, 2);
    const before = await state();
    expect(codeOf(await followUp(rid, actors.alice.idToken))).toBe('FOLLOW_UP_LIMIT_REACHED');
    await adminUpdate(A, { 'settings.followUp.maxPerRequest': 0 });
    expect(codeOf(await followUp(rid, actors.alice.idToken))).toBe('FOLLOW_UPS_OFF');
    expect(await state()).toBe(before);
  });

  it('only while pending; never by someone outside the company', async () => {
    const rid = await reported(await newItem());
    await ageReport(rid, 2);
    for (const token of [actors.carol.idToken, actors.dave.idToken, actors.eve.idToken]) {
      expect(codeOf(await followUp(rid, token))).toBe('PERMISSION_DENIED');
    }
    expect(codeOf(await followUp('missingAAAAAAAAAAAA1', actors.bob.idToken))).toBe(
      'ENTRY_NOT_FOUND',
    );
    await cancel(rid, actors.bob.idToken);
    expect(codeOf(await followUp(rid, actors.bob.idToken))).toBe('REQUEST_NOT_PENDING');
  });
});

describe('withdraw and Don’t order (FR-PUR-06, D-125)', () => {
  it('the reporter withdraws: cancelled (withdrawn), its history, procurement cleared without touching updatedAt or version, an audit entry and the event', async () => {
    const id = await newItem();
    const before = await item(id);
    const rid = await reported(id);
    const res = await cancel(rid, actors.bob.idToken);
    expect(res.body.result).toEqual({
      status: 'cancelled',
      closeReason: 'withdrawn',
      applied: true,
    });
    expect(await request(rid)).toMatchObject({
      status: 'cancelled',
      closeReason: 'withdrawn',
      closedBy: actors.bob.uid,
      closedByName: 'Bob Employee',
      version: 2,
    });
    expect((await history(rid)).map((e) => [e.id, e.fromStatus, e.toStatus])).toEqual([
      ['0001_reported', undefined, 'pending'],
      ['0002_withdrawn', 'pending', 'cancelled'],
    ]);
    expect(await item(id)).toEqual({ ...before, procurement: { state: 'none' } });
    expect((await restockAudit()).map((e) => e['action']).sort()).toEqual([
      'purchase_request.reported',
      'purchase_request.withdrawn',
    ]);
    expect((await restockEvents()).map((e) => [e.type, e.payload['closeReason']])).toEqual([
      ['request.cancelled', 'withdrawn'],
      ['request.created', undefined],
    ]);
  });

  it("a manager cancels someone else's report, with a reason that stays on the request", async () => {
    const rid = await reported(await newItem());
    const res = await cancel(rid, actors.alice.idToken, { note: 'Found a full box in the van.' });
    expect(res.body.result).toEqual({
      status: 'cancelled',
      closeReason: 'cancelled',
      applied: true,
    });
    expect(await request(rid)).toMatchObject({
      closeReason: 'cancelled',
      decisionNote: 'Found a full box in the van.',
      closedBy: actors.alice.uid,
    });
    const audit = (await restockAudit()).find((e) => e['action'] === 'purchase_request.cancelled');
    expect(audit?.['metadata']).toMatchObject({ reasonGiven: true });
    expect(
      JSON.stringify([await restockAudit(), await restockEvents(), await history(rid)]),
    ).not.toContain('van');
  });

  it('nobody else withdraws; an employee gives no reason; refusals write nothing', async () => {
    const rid = await reported(await newItem());
    const before = await state();
    expect(codeOf(await cancel(rid, frank.idToken))).toBe('PERMISSION_DENIED');
    expect(codeOf(await cancel(rid, actors.bob.idToken, { note: 'Not needed.' }))).toBe(
      'PERMISSION_DENIED',
    );
    expect(codeOf(await cancel(rid, actors.carol.idToken))).toBe('PERMISSION_DENIED');
    expect(codeOf(await cancel('missingAAAAAAAAAAAA1', actors.alice.idToken))).toBe(
      'ENTRY_NOT_FOUND',
    );
    expect(await state()).toBe(before);
  });

  it("Don't order: managers only, with a reason; rejected, procurement cleared; a retry reports it; a second is REQUEST_NOT_PENDING", async () => {
    const id = await newItem();
    const rid = await reported(id);
    const before = await state();
    expect(codeOf(await reject(rid, actors.bob.idToken))).toBe('PERMISSION_DENIED');
    expect(codeOf(await reject(rid, actors.alice.idToken, {}))).toBe('INVALID_INPUT');
    expect(codeOf(await reject(rid, actors.alice.idToken, { note: 'x'.repeat(201) }))).toBe(
      'INVALID_INPUT',
    );
    expect(await state()).toBe(before);

    const requestId = crypto.randomUUID();
    const res = await reject(rid, actors.alice.idToken, { note: REASON }, requestId);
    expect(res.body.result).toEqual({ status: 'rejected', closeReason: 'rejected', applied: true });
    expect(await request(rid)).toMatchObject({
      status: 'rejected',
      decisionNote: REASON,
      version: 2,
    });
    expect((await item(id)).procurement).toEqual({ state: 'none' });
    const audit = (await restockAudit()).find((e) => e['action'] === 'purchase_request.rejected');
    expect(audit?.['metadata']).toEqual({
      itemId: id,
      itemName: 'Cyan ink 700 ml',
      reasonGiven: true,
    });
    expect(JSON.stringify(await restockAudit())).not.toContain('Discontinued');

    const after = await state();
    expect(
      (await reject(rid, actors.alice.idToken, { note: REASON }, requestId)).body.result,
    ).toEqual({
      status: 'rejected',
      closeReason: 'rejected',
      applied: false,
    });
    expect(codeOf(await reject(rid))).toBe('REQUEST_NOT_PENDING');
    expect(codeOf(await cancel(rid, actors.bob.idToken))).toBe('REQUEST_NOT_PENDING');
    expect(await state()).toBe(after);
  });

  it('an order is not withdrawn by its reporter, rejected or followed up (slice 2 lets managers cancel it)', async () => {
    const id = await newItem();
    const rid = await reported(id);
    await seedOrdered(id, rid);
    await ageReport(rid, 3);
    const before = await state();
    expect(codeOf(await cancel(rid, actors.bob.idToken))).toBe('PERMISSION_DENIED');
    expect(codeOf(await reject(rid))).toBe('REQUEST_NOT_PENDING');
    expect(codeOf(await followUp(rid, actors.bob.idToken))).toBe('REQUEST_NOT_PENDING');
    expect(await state()).toBe(before);
  });
});

describe('archiving an item (D-125)', () => {
  it('cancels its pending report (item_archived): history, an audit entry, the event; the item archived with procurement cleared', async () => {
    const id = await newItem();
    const rid = await reported(id);
    expect((await archive(id)).body.result).toEqual({ changed: true });
    expect(await request(rid)).toMatchObject({
      status: 'cancelled',
      closeReason: 'item_archived',
      closedBy: actors.alice.uid,
      version: 2,
    });
    expect((await history(rid)).map((e) => e.id)).toEqual(['0001_reported', '0002_item_archived']);
    expect(await item(id)).toMatchObject({ status: 'archived', procurement: { state: 'none' } });
    expect(
      (await restockAudit()).find((e) => e['action'] === 'purchase_request.cancelled')?.[
        'metadata'
      ],
    ).toEqual({ itemId: id, itemName: 'Cyan ink 700 ml', closeReason: 'item_archived' });
    expect((await restockEvents()).map((e) => [e.type, e.payload['closeReason']])).toContainEqual([
      'request.cancelled',
      'item_archived',
    ]);

    // Restoring doesn't reopen it; the item can be reported again.
    expect(
      (await call('restoreItem', { companyId: COMPANY_A, id }, actors.alice.idToken)).status,
    ).toBe(200);
    expect((await item(id)).procurement).toEqual({ state: 'none' });
    expect((await request(rid)).status).toBe('cancelled');
    expect(await reported(id)).not.toBe(rid);
  });

  it('an item on order is refused with ITEM_ON_ORDER, and nothing is written', async () => {
    const id = await newItem();
    const rid = await reported(id);
    await seedOrdered(id, rid);
    const before = await state();
    expect(codeOf(await archive(id))).toBe('ITEM_ON_ORDER');
    expect(await state()).toBe(before);
  });

  it('a pointer to a report that is gone never blocks archiving; the item is cleared', async () => {
    const id = await newItem();
    await adminUpdate(`${A}/items/${id}`, {
      procurement: {
        state: 'ordered',
        requestId: 'goneAAAAAAAAAAAAAAA1',
        reportedAt: Timestamp.now(),
        orderedAt: Timestamp.now(),
        expectedArrivalDate: '2030-01-07',
        overdueFrom: Timestamp.now(),
      },
    });
    expect((await archive(id)).body.result).toEqual({ changed: true });
    expect((await item(id)).procurement).toEqual({ state: 'none' });
    expect(await restockAudit()).toEqual([]);
  });
});

describe('access modes and limits', () => {
  it(
    'a read-only company and a deactivated one refuse all four, writing nothing',
    async () => {
      const id = await newItem();
      const rid = await reported(id);
      await ageReport(rid, 2);
      const calls = () => [
        report(id, actors.alice.idToken),
        followUp(rid, actors.bob.idToken),
        cancel(rid, actors.bob.idToken),
        reject(rid),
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

  it('each callable counts against its own per-user hourly limit; a retry and a refusal count nothing', async () => {
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, reportLowStockPerHourPerUser: 2 } },
    });
    const [one, two, three] = [await newItem('One'), await newItem('Two'), await newItem('Three')];
    const requestId = crypto.randomUUID();
    expect((await report(one, actors.bob.idToken, {}, requestId)).status).toBe(200);
    expect((await report(one, actors.bob.idToken, {}, requestId)).status).toBe(200); // a retry
    expect(codeOf(await report(one, actors.bob.idToken))).toBe('REQUEST_ALREADY_OPEN'); // refused
    expect((await report(two, actors.bob.idToken)).status).toBe(200);
    const limited = await report(three, actors.bob.idToken);
    expect(codeOf(limited)).toBe('RATE_LIMITED');
    expect(detailsOf(limited)).toEqual({ retryAfterSeconds: expect.any(Number) as number });
    // Another person has their own budget.
    expect((await report(three, frank.idToken)).status).toBe(200);
  });

  it('a config without the key refuses only that callable (INTERNAL), writing nothing', async () => {
    const rid = await reported(await newItem());
    const rest = Object.fromEntries(
      Object.entries(TEST_RATE_LIMITS).filter(([key]) => key !== 'sendFollowUpPerHourPerUser'),
    );
    await seedConfig(env, { config: { rateLimits: rest } });
    await ageReport(rid, 2);
    const before = await state();
    expect(codeOf(await followUp(rid, actors.bob.idToken))).toBe('INTERNAL');
    expect(await state()).toBe(before);
    expect((await report(await newItem('Another'), actors.bob.idToken)).status).toBe(200);
  });
});

describe('races (D-125 §8)', () => {
  beforeEach(async () => {
    await seedRaceManagers(env, COMPANY_A, racers);
  });

  /**
   * One call, retried with the same requestId when its transaction gave up under contention
   * (INTERNAL: Firestore's attempts ran out). The owner's rule: an abort is retryable with the
   * same submission, which then finds what the first attempt did, or does it.
   */
  async function settled(run: (requestId: string) => Promise<CallResult>): Promise<CallResult> {
    const requestId = crypto.randomUUID();
    let res = await run(requestId);
    for (let i = 0; i < 3 && codeOf(res) === 'INTERNAL'; i += 1) res = await run(requestId);
    return res;
  }

  it(
    'ten members report one item at once: exactly one report; nine REQUEST_ALREADY_OPEN naming it',
    async () => {
      const id = await newItem();
      const results = await Promise.all(
        racers.map((racer) => settled((requestId) => report(id, racer.idToken, {}, requestId))),
      );
      const made = results.filter((r) => r.status === 200);
      expect(made, JSON.stringify(results.map((r) => r.body))).toHaveLength(1);
      const rid = (made[0]?.body.result as { purchaseRequestId: string }).purchaseRequestId;
      const refused = results.filter((r) => r.status !== 200);
      expect(refused.map(codeOf)).toEqual(Array(9).fill('REQUEST_ALREADY_OPEN'));
      expect(refused.map(detailsOf)).toEqual(Array(9).fill({ purchaseRequestId: rid }));
      expect((await adminList(`${A}/purchaseRequests`)).map((d) => d.id)).toEqual([rid]);
      expect((await item(id)).procurement.requestId).toBe(rid);
      expect(await historyCount()).toBe(1);
      expect((await restockEvents()).map((e) => e.type)).toEqual(['request.created']);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'members follow up at the same moment: exactly one follow-up; the rest FOLLOW_UP_TOO_SOON',
    async () => {
      const rid = await reported(await newItem());
      await ageReport(rid, 2);
      const results = await Promise.all(
        racers
          .slice(0, 6)
          .map((racer) => settled((requestId) => followUp(rid, racer.idToken, requestId))),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status !== 200).map(codeOf)).toEqual(
        Array(5).fill('FOLLOW_UP_TOO_SOON'),
      );
      expect(await request(rid)).toMatchObject({ followUpCount: 1, version: 2 });
      expect(await history(rid)).toHaveLength(2);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'withdraw against Don’t order: exactly one closes it; the other is REQUEST_NOT_PENDING',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        const rid = await reported(await newItem(`Round ${String(round)}`));
        const [withdrawn, rejected] = await Promise.all([
          settled((requestId) => cancel(rid, actors.bob.idToken, {}, requestId)),
          settled((requestId) => reject(rid, actors.alice.idToken, { note: REASON }, requestId)),
        ]);
        expect([withdrawn, rejected].filter((r) => r.status === 200)).toHaveLength(1);
        expect([withdrawn, rejected].filter((r) => r.status !== 200).map(codeOf)).toEqual([
          'REQUEST_NOT_PENDING',
        ]);
        expect(await history(rid)).toHaveLength(2);
      }
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'archiving against reporting: never a pending report on an archived item',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        const id = await newItem(`Race ${String(round)}`);
        const [made, archived] = await Promise.all([
          settled((requestId) => report(id, actors.bob.idToken, {}, requestId)),
          archive(id),
        ]);
        expect(archived.status).toBe(200);
        const after = await item(id);
        expect(after).toMatchObject({ status: 'archived', procurement: { state: 'none' } });
        if (made.status === 200) {
          // The report won: archiving then cancelled it.
          const rid = (made.body.result as { purchaseRequestId: string }).purchaseRequestId;
          expect(await request(rid)).toMatchObject({
            status: 'cancelled',
            closeReason: 'item_archived',
          });
        } else {
          expect(codeOf(made)).toBe('ITEM_ARCHIVED');
        }
      }
      const open = (await adminList(`${A}/purchaseRequests`)).filter(
        (r) => r.data['status'] === 'pending',
      );
      expect(open).toEqual([]);
    },
    RACE_TIMEOUT_MS,
  );
});
