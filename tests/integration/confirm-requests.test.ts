import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  confirmRequestDocSchema,
  confirmRequestItemDocSchema,
  eventDocSchema,
  itemDocSchema,
  stockMovementDocSchema,
  type StockMovementDoc,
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
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { seedItems } from '../support/items';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

/**
 * "Please confirm quantity" requests over the wire (D-093, D-109, slice 2): sending, answering by
 * an Update save, cancelling and archiving, every refusal, the exact-200 case and the 201st, and
 * the stock suites again with answers mixed in (concurrency, the integrity job, usage).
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
  racers = await createRaceUsers(6, 'confirm-racer');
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
const DAY = 86_400_000;
const MESSAGE = "It's been a month since we updated the inks. Please confirm quantity. Thanks!";
const codeOf = (res: CallResult) => res.body.error?.message;

/**
 * For the tests that make the first call of several functions: each first call starts a function
 * worker in the emulator (about 0.5 s on a laptop, several seconds on the 2-core CI runner), on
 * top of the work itself. Measured on a laptop (2026-10-26): a 200-item send 93 ms, cancelling
 * 200 items 555 ms, a refused call 10–30 ms once warm. Generous, for these tests only.
 */
const COLD_CALLS_TIMEOUT_MS = 60_000;

async function newItem(quantity: number, name = 'Black ink 700 ml'): Promise<string> {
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
        minQuantity: null,
        custom: {},
      },
    },
    actors.alice.idToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { id: string }).id;
}

const EVERYONE = { kind: 'everyone' };
const send = (
  scope: Record<string, unknown>,
  token: string = actors.alice.idToken,
  extra: Record<string, unknown> = {},
) =>
  call(
    'sendConfirmRequest',
    {
      companyId: COMPANY_A,
      requestId: crypto.randomUUID(),
      scope,
      audience: EVERYONE,
      message: MESSAGE,
      ...extra,
    },
    token,
  );

async function sent(
  scope: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const res = await send(scope, undefined, extra);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { confirmRequestId: string }).confirmRequestId;
}

const cancel = (confirmRequestId: string, token: string = actors.alice.idToken) =>
  call(
    'cancelConfirmRequest',
    { companyId: COMPANY_A, requestId: crypto.randomUUID(), confirmRequestId },
    token,
  );

const adjust = (
  itemId: string,
  change: Record<string, unknown>,
  token: string = actors.bob.idToken,
  requestId: string = crypto.randomUUID(),
) => call('adjustStock', { companyId: COMPANY_A, itemId, requestId, ...change }, token);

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
const item = async (id: string) => itemDocSchema.parse(await adminRead(`${A}/items/${id}`));
const request = async (id: string) =>
  confirmRequestDocSchema.parse(await adminRead(`${A}/confirmRequests/${id}`));
const requestItem = async (id: string, itemId: string) =>
  confirmRequestItemDocSchema.parse(
    await adminRead(`${A}/confirmRequests/${id}/requestItems/${itemId}`),
  );
const manual = async (itemId: string): Promise<StockMovementDoc[]> =>
  (await adminList(`${A}/stockMovements`))
    .map((m) => stockMovementDocSchema.parse(m.data))
    .filter((m) => m.itemId === itemId && m.source.type === 'manual');
/** Everything a send or cancel could write, to prove a refusal wrote nothing. */
const state = async () =>
  JSON.stringify(
    await Promise.all(
      ['items', 'confirmRequests', 'auditLog', 'events'].map((name) => adminList(`${A}/${name}`)),
    ),
  );

/** Open requests counted by the cap (status is all the count reads). */
async function seedOpenRequests(count: number) {
  await asAdmin(env, async (db) => {
    for (let i = 0; i < count; i += 1) {
      await setDoc(doc(db, `${A}/confirmRequests/open${String(i).padStart(16, '0')}`), {
        status: 'open',
      });
    }
  });
}

async function seedCategory(id: string, name: string) {
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `${A}/categories/${id}`), { name, status: 'active' });
    await setDoc(doc(db, `${A}/locations/${id}`), { name, status: 'active' });
  });
}

describe('sending (D-093, D-109)', () => {
  it("a manager asks about an item: the request, its requestItem, the item's two fields, an audit entry without the message, one event", async () => {
    const id = await newItem(14);
    const before = await item(id);
    const res = await send({ kind: 'items', itemIds: [id] });
    expect(res.status).toBe(200);
    const { confirmRequestId: rid, ...rest } = res.body.result as {
      confirmRequestId: string;
      created: boolean;
      itemCount: number;
      skipped: number;
    };
    expect(rest).toEqual({ created: true, itemCount: 1, skipped: 0 });

    const sentRequest = await request(rid);
    expect(sentRequest).toMatchObject({
      message: MESSAGE,
      scope: { kind: 'items' },
      itemCount: 1,
      remaining: 1,
      status: 'open',
      createdBy: actors.alice.uid,
      createdByName: 'Alice Manager',
      audience: EVERYONE,
      audienceKeys: ['everyone'],
      confirmRequestId: rid,
    });
    expect(sentRequest.dueAt.toMillis() - sentRequest.createdAt.toMillis()).toBe(7 * DAY);
    expect(await requestItem(rid, id)).toEqual({
      itemName: 'Black ink 700 ml',
      unit: 'each',
      status: 'open',
    });
    // The two fields, and nothing else: updatedAt and version untouched (D-093 ★).
    const after = await item(id);
    expect(after).toEqual({ ...before, pendingConfirm: true, confirmRequestId: rid });

    const audit = (await adminList(`${A}/auditLog`)).filter((e) =>
      String(e.data['action']).startsWith('confirm_request.'),
    );
    expect(audit.map((e) => e.data)).toEqual([
      expect.objectContaining({
        action: 'confirm_request.created',
        targetId: rid,
        metadata: { itemCount: 1, skipped: 0, scope: 'items', dueDays: 7, audience: 'everyone' },
      }),
    ]);
    const events = (await adminList(`${A}/events`)).map((e) => eventDocSchema.parse(e.data));
    expect(events.map((e) => [e.type, e.payload['confirmRequestId'], e.audience])).toEqual([
      ['stock.confirm_requested', rid, EVERYONE],
    ]);
    expect(JSON.stringify([audit, events])).not.toContain('Please confirm');
  });

  it('a retry with the same requestId returns the same request and writes nothing more', async () => {
    const id = await newItem(5);
    const requestId = crypto.randomUUID();
    const body = {
      companyId: COMPANY_A,
      requestId,
      scope: { kind: 'items', itemIds: [id] },
      audience: EVERYONE,
      message: MESSAGE,
      dueDays: 3,
    };
    const first = await call('sendConfirmRequest', body, actors.alice.idToken);
    const before = await state();
    const again = await call('sendConfirmRequest', body, actors.alice.idToken);
    expect(again.body.result).toEqual({
      confirmRequestId: (first.body.result as { confirmRequestId: string }).confirmRequestId,
      created: false,
      itemCount: 1,
      skipped: 0,
    });
    expect(await state()).toBe(before);
  });

  it("a category's active items, archived ones left out; items already asked about are skipped and counted", async () => {
    const cat = 'catInksAAAAAAAAAAAA1';
    await seedCategory(cat, 'Inks');
    await seedItems(env, COMPANY_A, [
      { id: 'inkAAAAAAAAAAAAAAAA1', name: 'Ink 1', categoryId: cat },
      { id: 'inkAAAAAAAAAAAAAAAA2', name: 'Ink 2', categoryId: cat },
      { id: 'inkAAAAAAAAAAAAAAAA3', name: 'Ink 3', categoryId: cat, status: 'archived' },
      { id: 'inkAAAAAAAAAAAAAAAA4', name: 'Paper', categoryId: null },
    ]);
    await sent({ kind: 'items', itemIds: ['inkAAAAAAAAAAAAAAAA1'] });
    const res = await send({ kind: 'category', id: cat });
    expect(res.body.result).toMatchObject({ created: true, itemCount: 1, skipped: 1 });
    const rid = (res.body.result as { confirmRequestId: string }).confirmRequestId;
    expect((await adminList(`${A}/confirmRequests/${rid}/requestItems`)).map((d) => d.id)).toEqual([
      'inkAAAAAAAAAAAAAAAA2',
    ]);
    expect((await request(rid)).scope).toEqual({ kind: 'category', id: cat });

    // Everything skipped: no request at all, nothing written.
    const before = await state();
    const none = await send({ kind: 'category', id: cat });
    expect(none.body.result).toEqual({
      confirmRequestId: null,
      created: false,
      itemCount: 0,
      skipped: 2,
    });
    expect(await state()).toBe(before);
  });

  it(
    'exactly 200 items in a category: one request of 200; 201 in a location: CONFIRM_TOO_MANY_ITEMS, nothing written',
    async () => {
      const place = 'placeAAAAAAAAAAAAAA1';
      await seedCategory(place, 'Back room');
      const ids = Array.from({ length: 201 }, (_, i) => `bulk${String(i).padStart(16, '0')}`);
      await seedItems(
        env,
        COMPANY_A,
        ids.map((id, i) => ({
          id,
          name: `Bulk ${String(i)}`,
          categoryId: i < 200 ? place : null,
          locationId: place,
        })),
      );
      const before = await state();
      const refused = await send({ kind: 'location', id: place });
      expect(codeOf(refused)).toBe('CONFIRM_TOO_MANY_ITEMS');
      expect(await state()).toBe(before);

      const res = await send({ kind: 'category', id: place });
      expect(res.body.result).toMatchObject({ created: true, itemCount: 200, skipped: 0 });
      const rid = (res.body.result as { confirmRequestId: string }).confirmRequestId;
      expect(await adminList(`${A}/confirmRequests/${rid}/requestItems`)).toHaveLength(200);
      const flagged = (await adminList(`${A}/items`)).filter(
        (d) => d.data['confirmRequestId'] === rid,
      );
      expect(flagged).toHaveLength(200);
      expect(await request(rid)).toMatchObject({ itemCount: 200, remaining: 200 });

      // Cancelling all 200 clears every one, still without touching updatedAt or version.
      expect((await cancel(rid)).body.result).toEqual({ changed: true });
      const cleared = (await adminList(`${A}/items`)).filter((d) => ids.includes(d.id));
      expect(
        cleared.filter((d) => 'pendingConfirm' in d.data || 'confirmRequestId' in d.data),
      ).toEqual([]);
      expect(new Set(cleared.map((d) => d.data['version']))).toEqual(new Set([1]));
    },
    RACE_TIMEOUT_MS,
  );

  it('100 open requests: the 101st is CONFIRM_LIMIT_REACHED and writes nothing (D-110)', async () => {
    const id = await newItem(3);
    await seedOpenRequests(100);
    const before = await state();
    expect(codeOf(await send({ kind: 'items', itemIds: [id] }))).toBe('CONFIRM_LIMIT_REACHED');
    expect(await state()).toBe(before);
    // Done and cancelled ones don't count: one fewer open, and the send goes through.
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `${A}/confirmRequests/open${'0'.repeat(16)}`), { status: 'done' });
    });
    expect((await send({ kind: 'items', itemIds: [id] })).status).toBe(200);
  });

  it(
    'every refusal: by code, nothing written',
    async () => {
      const id = await newItem(3);
      const archived = await newItem(1, 'Old ink');
      await call('archiveItem', { companyId: COMPANY_A, id: archived }, actors.alice.idToken);
      const before = await state();
      // One at a time: each case is a function, called in turn. Built as calls, all 18 started at
      // once, so the emulator had to start several function workers together and one user's calls
      // raced the per-user limiter: on the 2-core CI runner that took over 20 s (fe13b4b).
      const cases: Array<[string, () => Promise<CallResult>]> = [
        ['PERMISSION_DENIED', () => send({ kind: 'items', itemIds: [id] }, actors.bob.idToken)],
        ['PERMISSION_DENIED', () => send({ kind: 'items', itemIds: [id] }, actors.carol.idToken)],
        ['PERMISSION_DENIED', () => send({ kind: 'items', itemIds: [id] }, actors.eve.idToken)],
        ['ENTRY_NOT_FOUND', () => send({ kind: 'items', itemIds: ['missingAAAAAAAAAAAA1'] })],
        ['ITEM_ARCHIVED', () => send({ kind: 'items', itemIds: [archived] })],
        ['ENTRY_NOT_FOUND', () => send({ kind: 'category', id: 'missingAAAAAAAAAAAA1' })],
        ['ENTRY_NOT_FOUND', () => send({ kind: 'location', id: 'missingAAAAAAAAAAAA1' })],
        ['INVALID_INPUT', () => send({ kind: 'items', itemIds: [id, id] })],
        ['INVALID_INPUT', () => send({ kind: 'items', itemIds: [] })],
        ['INVALID_INPUT', () => send({ kind: 'supplier', id })],
        ['INVALID_INPUT', () => send({ kind: 'items', itemIds: [id] }, undefined, { message: '' })],
        [
          'INVALID_INPUT',
          () => send({ kind: 'items', itemIds: [id] }, undefined, { message: 'x'.repeat(301) }),
        ],
        ['INVALID_INPUT', () => send({ kind: 'items', itemIds: [id] }, undefined, { dueDays: 0 })],
        ['INVALID_INPUT', () => send({ kind: 'items', itemIds: [id] }, undefined, { dueDays: 31 })],
        [
          'INVALID_INPUT',
          () => send({ kind: 'items', itemIds: [id] }, undefined, { dueDays: 1.5 }),
        ],
        [
          'INVALID_INPUT',
          () => send({ kind: 'items', itemIds: Array.from({ length: 201 }, () => id) }),
        ],
        ['PERMISSION_DENIED', () => cancel('missingAAAAAAAAAAAA1', actors.bob.idToken)],
        ['ENTRY_NOT_FOUND', () => cancel('missingAAAAAAAAAAAA1')],
      ];
      for (const [code, run] of cases) expect(codeOf(await run()), code).toBe(code);
      expect(await state()).toBe(before);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it(
    'a read-only company can neither send, cancel nor answer',
    async () => {
      const id = await newItem(10);
      const rid = await sent({ kind: 'items', itemIds: [id] });
      await seedSubscription(env, COMPANY_A, {
        status: 'trial_expired',
        trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
      });
      const before = await state();
      expect(codeOf(await send({ kind: 'items', itemIds: [id] }))).toBe('ENTITLEMENT_READ_ONLY');
      expect(codeOf(await cancel(rid))).toBe('ENTITLEMENT_READ_ONLY');
      expect(codeOf(await adjust(id, { mode: 'set', quantity: 10 }))).toBe('ENTITLEMENT_READ_ONLY');
      expect(await state()).toBe(before);
    },
    COLD_CALLS_TIMEOUT_MS,
  );
});

describe('who is asked (D-111)', () => {
  const people = (...uids: string[]) => ({ kind: 'people', uids });
  /** The request as the app reads it, signed in as `user` (the real rules decide). */
  const readAs = (user: TestUser, rid: string) =>
    getDoc(
      doc(
        env.authenticatedContext(user.uid, { email: user.email, email_verified: true }).firestore(),
        `${A}/confirmRequests/${rid}`,
      ),
    );

  it('chosen people, of any role: the audience, its keys and the ID on the request; their names only in the audit entry', async () => {
    const id = await newItem(4);
    const audience = people(actors.bob.uid, actors.alice.uid);
    const res = await send({ kind: 'items', itemIds: [id] }, undefined, { audience });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rid = (res.body.result as { confirmRequestId: string }).confirmRequestId;
    expect(await request(rid)).toMatchObject({
      audience,
      audienceKeys: [actors.bob.uid, actors.alice.uid],
      confirmRequestId: rid,
    });
    expect(JSON.stringify(await adminRead(`${A}/confirmRequests/${rid}`))).not.toContain('Bob');

    const [created] = (await adminList(`${A}/auditLog`)).filter(
      (e) => e.data['action'] === 'confirm_request.created',
    );
    expect(created?.data['metadata']).toEqual({
      itemCount: 1,
      skipped: 0,
      scope: 'items',
      dueDays: 7,
      audience: 'people',
      audienceCount: 2,
      audienceNames: 'Bob Employee, Alice Manager',
    });
    const events = (await adminList(`${A}/events`)).map((e) => eventDocSchema.parse(e.data));
    expect(events.map((e) => e.audience)).toEqual([audience]);
  });

  it('anyone not an active member of this company is MEMBER_NOT_FOUND; a bad audience is INVALID_INPUT; nothing written', async () => {
    const id = await newItem(4);
    const before = await state();
    const items = { kind: 'items', itemIds: [id] };
    const cases: Array<[string, unknown]> = [
      ['MEMBER_NOT_FOUND', people(actors.eve.uid)], // removed from this company
      ['MEMBER_NOT_FOUND', people(actors.carol.uid)], // another company's manager
      ['MEMBER_NOT_FOUND', people(actors.dave.uid)], // in no company
      ['MEMBER_NOT_FOUND', people(actors.bob.uid, 'unknownUidAAAAAAAAAAAAAAAAAA')],
      ['INVALID_INPUT', people()],
      ['INVALID_INPUT', people(actors.bob.uid, actors.bob.uid)],
      ['INVALID_INPUT', people('everyone')],
      [
        'INVALID_INPUT',
        people(...Array.from({ length: 21 }, (_, n) => `user${String(n).padStart(24, '0')}`)),
      ],
      ['INVALID_INPUT', { kind: 'team' }],
      ['INVALID_INPUT', undefined],
    ];
    for (const [code, audience] of cases) {
      expect(codeOf(await send(items, undefined, { audience })), JSON.stringify(audience)).toBe(
        code,
      );
    }
    expect(await state()).toBe(before);
  });

  it("someone outside the audience can't read the request, but their Update still answers it", async () => {
    const id = await newItem(6);
    const rid = await sent(
      { kind: 'items', itemIds: [id] },
      { audience: people(actors.alice.uid) },
    );
    await expect(readAs(actors.bob, rid)).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await readAs(actors.alice, rid)).exists()).toBe(true);

    expect((await adjust(id, { mode: 'set', quantity: 6, expectedQuantity: 6 })).status).toBe(200);
    expect(await request(rid)).toMatchObject({ status: 'done', remaining: 0 });
    expect(await requestItem(rid, id)).toMatchObject({
      status: 'answered',
      answeredBy: actors.bob.uid,
    });
  });

  it(
    'answers and new sends at once: every call succeeds, and the open count stays exact (D-110)',
    async () => {
      // Each answer closes a request (writes it) while each send counts the open ones.
      const answered = await Promise.all(
        [1, 2, 3, 4, 5].map((n) => newItem(2, `Answered ${String(n)}`)),
      );
      const fresh = await Promise.all([1, 2, 3, 4, 5].map((n) => newItem(2, `New ${String(n)}`)));
      for (const id of answered) await sent({ kind: 'items', itemIds: [id] });
      const results = await Promise.all([
        ...answered.map((id) => adjust(id, { mode: 'set', quantity: 2, expectedQuantity: 2 })),
        ...fresh.map((id) => send({ kind: 'items', itemIds: [id] })),
      ]);
      expect(results.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 200));
      const statuses = (await adminList(`${A}/confirmRequests`)).map((d) => d.data['status']);
      expect(statuses.filter((s) => s === 'done')).toHaveLength(5);
      expect(statuses.filter((s) => s === 'open')).toHaveLength(5);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it(
    'the cap under a race: at 99 open, six managers send at once and exactly one gets through (D-110)',
    async () => {
      // Six managers, so the calls run side by side (one user's calls queue behind each other).
      const ids: string[] = [];
      for (let i = 0; i < racers.length; i += 1) ids.push(await newItem(1, `Race ${String(i)}`));
      await seedRaceManagers(env, COMPANY_A, racers);
      await seedOpenRequests(99);
      const results = await Promise.all(
        racers.map((u, i) => send({ kind: 'items', itemIds: [ids[i] ?? ''] }, u.idToken)),
      );
      const outcomes = results.map((r) => (r.status === 200 ? 'sent' : codeOf(r)));
      expect(outcomes.filter((o) => o === 'sent')).toHaveLength(1);
      expect(outcomes.filter((o) => o === 'CONFIRM_LIMIT_REACHED')).toHaveLength(racers.length - 1);
      const open = (await adminList(`${A}/confirmRequests`)).filter(
        (d) => d.data['status'] === 'open',
      );
      expect(open).toHaveLength(100);
    },
    RACE_TIMEOUT_MS,
  );
});

describe('answering by an Update save (D-093, D-109)', () => {
  it('a confirming count: answered with snapshots, the item leaves the request, nothing added to usage', async () => {
    const id = await newItem(14);
    const rid = await sent({ kind: 'items', itemIds: [id] });
    const res = await adjust(id, { mode: 'set', quantity: 14, expectedQuantity: 14 });
    expect(res.status).toBe(200);
    const movementId = (res.body.result as { movementId: string }).movementId;
    const [movement] = await manual(id);
    expect(movement).toMatchObject({
      delta: 0,
      confirm: { requestId: rid },
      usage: expect.objectContaining({
        used: 0,
        received: 0,
        countedLower: 0,
        countedHigher: 0,
      }) as unknown,
    });
    expect(await requestItem(rid, id)).toMatchObject({
      status: 'answered',
      movementId,
      answeredBy: actors.bob.uid,
      answeredByName: 'Bob Employee',
      answeredQuantity: 14,
    });
    expect(await request(rid)).toMatchObject({ status: 'done', remaining: 0 });
    const after = await item(id);
    expect(after.pendingConfirm).toBeUndefined();
    expect(after.confirmRequestId).toBeUndefined();
  });

  it('a lower count is Used and countedLower; a higher one Received and countedHigher; later saves are ordinary', async () => {
    const low = await newItem(14, 'Low');
    const high = await newItem(14, 'High');
    const rid = await sent({ kind: 'items', itemIds: [low, high] });
    await adjust(low, { mode: 'set', quantity: 11 });
    await adjust(high, { mode: 'delta', delta: 2 }, actors.alice.idToken);
    expect((await manual(low))[0]?.usage).toMatchObject({
      used: 3,
      received: 0,
      countedLower: 3,
      countedHigher: 0,
    });
    expect((await manual(high))[0]?.usage).toMatchObject({
      used: 0,
      received: 2,
      countedLower: 0,
      countedHigher: 2,
    });
    expect(await request(rid)).toMatchObject({ status: 'done', remaining: 0 });
    // The next save is an ordinary change: no confirm, no counted amounts.
    await adjust(low, { mode: 'set', quantity: 10 });
    const later = (await manual(low)).find((m) => m.newQuantity === 10);
    expect(later?.confirm).toBeUndefined();
    expect(later?.usage).toMatchObject({ used: 1, countedLower: 0 });
  });

  it('one of two answered: the request counts down and stays open', async () => {
    const one = await newItem(5, 'One');
    const two = await newItem(5, 'Two');
    const rid = await sent({ kind: 'items', itemIds: [one, two] });
    await adjust(one, { mode: 'set', quantity: 5 });
    expect(await request(rid)).toMatchObject({ status: 'open', remaining: 1, itemCount: 2 });
    expect((await item(two)).pendingConfirm).toBe(true);
  });

  it('a retry of the answering save changes nothing', async () => {
    const id = await newItem(9);
    const rid = await sent({ kind: 'items', itemIds: [id] });
    const requestId = crypto.randomUUID();
    await adjust(id, { mode: 'set', quantity: 8 }, actors.bob.idToken, requestId);
    const before = await state();
    const again = await adjust(id, { mode: 'set', quantity: 8 }, actors.bob.idToken, requestId);
    expect(again.body.result).toMatchObject({ applied: false });
    expect(await state()).toBe(before);
    expect(await request(rid)).toMatchObject({ remaining: 0 });
  });

  it('editing a pending item keeps its request fields (updateItem writes only what changed)', async () => {
    const id = await newItem(4);
    const rid = await sent({ kind: 'items', itemIds: [id] });
    const res = await call(
      'updateItem',
      { companyId: COMPANY_A, id, expectedVersion: 1, changes: { name: 'Black ink 1 L' } },
      actors.alice.idToken,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await item(id)).toMatchObject({
      name: 'Black ink 1 L',
      version: 2,
      pendingConfirm: true,
      confirmRequestId: rid,
    });
  });

  it('a correction of an answer corrects its counted part too (D-109)', async () => {
    const id = await newItem(14);
    await sent({ kind: 'items', itemIds: [id] });
    const res = await adjust(id, { mode: 'set', quantity: 11 });
    const movementId = (res.body.result as { movementId: string }).movementId;
    const corrected = await call(
      'correctMovement',
      {
        companyId: COMPANY_A,
        movementId,
        requestId: crypto.randomUUID(),
        intendedDelta: -1,
        note: 'Miscounted',
      },
      actors.alice.idToken,
    );
    expect(corrected.status, JSON.stringify(corrected.body)).toBe(200);
    const correction = stockMovementDocSchema.parse(
      await adminRead(`${A}/stockMovements/corr_${movementId}`),
    );
    // "used 3 (counted 3)" should have been "used 1 (counted 1)": −2 in both.
    expect(correction.usage).toMatchObject({
      used: -2,
      received: 0,
      countedLower: -2,
      countedHigher: 0,
    });
    expect(correction.confirm).toBeUndefined();
  });
});

describe('cancelling and archiving (D-093)', () => {
  it('cancel clears the open items only, names who and when, and a second cancel changes nothing', async () => {
    const answered = await newItem(5, 'Answered');
    const waiting = await newItem(5, 'Waiting');
    const rid = await sent({ kind: 'items', itemIds: [answered, waiting] });
    await adjust(answered, { mode: 'set', quantity: 5 });
    const before = await item(waiting);
    expect((await cancel(rid)).body.result).toEqual({ changed: true });
    expect(await request(rid)).toMatchObject({
      status: 'cancelled',
      remaining: 1,
      cancelledBy: actors.alice.uid,
      cancelledByName: 'Alice Manager',
    });
    const { pendingConfirm, confirmRequestId, ...rest } = before;
    expect([pendingConfirm, confirmRequestId]).toEqual([true, rid]);
    expect(await item(waiting)).toEqual(rest);
    expect((await requestItem(rid, waiting)).status).toBe('open');
    expect((await requestItem(rid, answered)).status).toBe('answered');
    const audit = (await adminList(`${A}/auditLog`)).map((e) => e.data['action']);
    expect(audit.filter((a) => a === 'confirm_request.cancelled')).toHaveLength(1);
    expect((await cancel(rid)).body.result).toEqual({ changed: false });
    expect((await adminList(`${A}/auditLog`)).length).toBe(audit.length);
  });

  it('archiving takes the item out; the last one archived closes the request as done; restore does not put it back', async () => {
    const one = await newItem(5, 'One');
    const two = await newItem(5, 'Two');
    const rid = await sent({ kind: 'items', itemIds: [one, two] });
    const archive = (id: string, name = 'archiveItem') =>
      call(name, { companyId: COMPANY_A, id }, actors.alice.idToken);
    expect((await archive(one)).status).toBe(200);
    expect((await requestItem(rid, one)).status).toBe('archived');
    expect(await request(rid)).toMatchObject({ status: 'open', remaining: 1 });
    expect((await item(one)).pendingConfirm).toBeUndefined();
    await archive(two);
    expect(await request(rid)).toMatchObject({ status: 'done', remaining: 0 });
    await archive(two, 'restoreItem');
    expect((await item(two)).pendingConfirm).toBeUndefined();
    expect((await requestItem(rid, two)).status).toBe('archived');
  });
});

describe('a broken request never blocks a stock change (D-109)', () => {
  const GHOST = 'ghostAAAAAAAAAAAAAA1';
  const at = Timestamp.fromMillis(Date.UTC(2026, 9, 1));
  /** Built when a test runs (the actors are created in beforeAll). */
  const closed = () => ({
    message: MESSAGE,
    scope: { kind: 'items' },
    itemCount: 1,
    createdBy: actors.alice.uid,
    createdByName: 'Alice Manager',
    dueAt: at,
    createdAt: at,
    updatedAt: at,
  });

  /** An item pointing at `requestId`, seeded directly (the API can't make this state). */
  async function pointing(requestId: string, request?: Record<string, unknown>) {
    const id = await newItem(14);
    await asAdmin(env, async (db) => {
      if (request !== undefined) {
        await setDoc(doc(db, `${A}/confirmRequests/${requestId}`), request);
        await setDoc(doc(db, `${A}/confirmRequests/${requestId}/requestItems/${id}`), {
          itemName: 'Black ink 700 ml',
          unit: 'each',
          status: 'open',
        });
      }
      await updateDoc(doc(db, `${A}/items/${id}`), {
        pendingConfirm: true,
        confirmRequestId: requestId,
      });
    });
    return id;
  }

  it.each([
    ['missing', undefined],
    ['already done', () => ({ ...closed(), remaining: 0, status: 'done', doneAt: at })],
    [
      'already cancelled',
      () => ({
        ...closed(),
        remaining: 1,
        status: 'cancelled',
        cancelledBy: actors.alice.uid,
        cancelledByName: 'Alice Manager',
        cancelledAt: at,
      }),
    ],
  ])(
    'a request that is %s: the Update succeeds as an ordinary change, the fields are cleared, the request is left alone',
    async (_, make) => {
      const id = await pointing(GHOST, make?.());
      const before = JSON.stringify(await adminList(`${A}/confirmRequests`));
      const res = await adjust(id, { mode: 'set', quantity: 13, expectedQuantity: 14 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const [movement] = await manual(id);
      expect(movement?.confirm).toBeUndefined();
      expect(movement?.usage).toMatchObject({ used: 1, countedLower: 0, countedHigher: 0 });
      const after = await item(id);
      expect([after.quantity, after.pendingConfirm, after.confirmRequestId]).toEqual([
        13,
        undefined,
        undefined,
      ]);
      expect(JSON.stringify(await adminList(`${A}/confirmRequests`))).toBe(before);
      if (make !== undefined) {
        expect((await requestItem(GHOST, id)).status).toBe('open');
      }
    },
  );

  it('archiving an item that points at a missing request succeeds and clears the fields', async () => {
    const id = await pointing(GHOST);
    const res = await call('archiveItem', { companyId: COMPANY_A, id }, actors.alice.idToken);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = await item(id);
    expect([after.status, after.pendingConfirm, after.confirmRequestId]).toEqual([
      'archived',
      undefined,
      undefined,
    ]);
    expect(await adminList(`${A}/confirmRequests`)).toEqual([]);
  });
});

describe('the stock suites again, with answers mixed in', () => {
  it(
    'two members answer the same item at once: one answer, one ordinary change, an unbroken chain',
    async () => {
      const id = await newItem(20);
      const rid = await sent({ kind: 'items', itemIds: [id] });
      const users = racers.slice(0, 2);
      await seedRaceManagers(env, COMPANY_A, users);
      const results = await Promise.all(
        users.map((u) => adjust(id, { mode: 'delta', delta: -1 }, u.idToken)),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      const movements = await manual(id);
      expect(movements.filter((m) => m.confirm !== undefined)).toHaveLength(1);
      expect(movements.map((m) => m.newQuantity).sort()).toEqual([18, 19]);
      expect((await item(id)).quantity).toBe(18);
      expect(await request(rid)).toMatchObject({ status: 'done', remaining: 0 });
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'six members answer six items of one request at once: all answered, the count exact, done',
    async () => {
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) ids.push(await newItem(10, `Racer item ${String(i)}`));
      const rid = await sent({ kind: 'items', itemIds: ids });
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        racers.map((u, i) => adjust(ids[i] ?? '', { mode: 'set', quantity: 9 }, u.idToken)),
      );
      expect(results.map((r) => r.status)).toEqual(results.map(() => 200));
      expect(await request(rid)).toMatchObject({ status: 'done', remaining: 0, itemCount: 6 });
      for (const id of ids) expect((await requestItem(rid, id)).status).toBe('answered');
    },
    RACE_TIMEOUT_MS,
  );

  it('the integrity job finds no drift after answers, cancels and archives', async () => {
    const a = await newItem(10, 'Integrity A');
    const b = await newItem(10, 'Integrity B');
    const c = await newItem(10, 'Integrity C');
    const rid = await sent({ kind: 'items', itemIds: [a, b, c] });
    await adjust(a, { mode: 'set', quantity: 7 });
    await adjust(b, { mode: 'set', quantity: 10 });
    await call('archiveItem', { companyId: COMPANY_A, id: c }, actors.alice.idToken);
    await cancel(rid);
    const res = await call('probeIntegrityCheck', {}, actors.dave.idToken);
    expect(res.status).toBe(200);
    const result = res.body.result as { probe: string; mismatchesConfirmed: number };
    expect(result.probe).toBe(PROBE_MARKER);
    expect(result.mismatchesConfirmed).toBe(0);
  });

  it("usage sums: Used and Received include the answers; the counted sums are the answers' part (D-109)", async () => {
    const id = await newItem(20);
    await adjust(id, { mode: 'delta', delta: -2 }); // ordinary use
    await sent({ kind: 'items', itemIds: [id] });
    await adjust(id, { mode: 'set', quantity: 15 }); // answer: 3 lower
    await adjust(id, { mode: 'delta', delta: 4 }); // ordinary add
    const sums = { used: 0, received: 0, countedLower: 0, countedHigher: 0 };
    for (const m of await manual(id)) {
      for (const key of Object.keys(sums) as Array<keyof typeof sums>) {
        sums[key] += m.usage?.[key] ?? 0;
      }
    }
    expect(sums).toEqual({ used: 5, received: 4, countedLower: 3, countedHigher: 0 });
  });
});
