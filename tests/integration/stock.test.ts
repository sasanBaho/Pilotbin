import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  adjustStockResultSchema,
  eventDocSchema,
  itemDocSchema,
  lowStockEventId,
  stockMovementDocSchema,
  type StockMovementDoc,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
 * Stock adjustments over the wire (FR-STK-01..07, FR-LOW-04, D-083), and the concurrency suite of
 * TEST_STRATEGY §6. Parallel callers are distinct users: one user's parallel calls race the
 * per-user rate-limit counter instead (D-066).
 */
let env: RulesTestEnvironment;
let actors: Actors;
let racers: TestUser[];
/**
 * Users racing over the real callable: 10, the size the other race suites use. TEST_STRATEGY §6
 * asks for 50, but the emulator runs one item's transactions one after another, with lock waits
 * and retry backoff: 50 at once took up to a minute even from a single function call, and 25
 * separate calls failed to start their workers on the 2-core CI runner (D-083).
 */
const RACERS = 10;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  racers = await createRaceUsers(RACERS, 'stock-racer');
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
const codeOf = (res: CallResult) => res.body.error?.message;

async function newItem(quantity: number, minQuantity: number | null): Promise<string> {
  const res = await call(
    'createItem',
    {
      companyId: COMPANY_A,
      requestId: crypto.randomUUID(),
      item: {
        name: 'Tiramisu',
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
  expect(res.status).toBe(200);
  return (res.body.result as { id: string }).id;
}

const adjust = (
  itemId: string,
  change: Record<string, unknown>,
  token: string,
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
/** The item's manual movements (the initial one left out). */
const manual = async (id: string): Promise<StockMovementDoc[]> =>
  (await adminList(`${A}/stockMovements`))
    .map((m) => stockMovementDocSchema.parse(m.data))
    .filter((m) => m.itemId === id && m.source.type === 'manual');

/** Each movement starts where another ended: sorted from `from`, no gaps and no overlaps. */
function chainFrom(movements: StockMovementDoc[], from: number): number[] {
  const byStart = new Map(movements.map((m) => [m.previousQuantity, m]));
  expect(byStart.size).toBe(movements.length);
  const path = [from];
  let at = from;
  for (let i = 0; i < movements.length; i += 1) {
    const next = byStart.get(at);
    if (next === undefined) throw new Error(`chain broken at ${String(at)}`);
    at = next.newQuantity;
    path.push(at);
  }
  return path;
}

describe('adjustStock over the wire', () => {
  it('an employee uses, a manager adds and counts: quantity, movements, no version bump, no audit', async () => {
    const id = await newItem(10, 4);
    const used = await adjust(id, { mode: 'delta', delta: -2 }, actors.bob.idToken);
    expect(used.status).toBe(200);
    expect(adjustStockResultSchema.parse(used.body.result)).toMatchObject({
      applied: true,
      previousQuantity: 10,
      newQuantity: 8,
      quantity: 8,
      lowStock: false,
    });
    await adjust(id, { mode: 'delta', delta: 5 }, actors.alice.idToken);
    const counted = await adjust(
      id,
      { mode: 'set', quantity: 14, expectedQuantity: 13 },
      actors.alice.idToken,
    );
    expect(counted.body.result).toMatchObject({ previousQuantity: 13, newQuantity: 14, delta: 1 });
    expect(await item(id)).toMatchObject({ quantity: 14, version: 1, updatedBy: actors.alice.uid });
    expect(chainFrom(await manual(id), 10)).toEqual([10, 8, 13, 14]);
    const audit = (await adminList(`${A}/auditLog`)).map((e) => e.data['action']);
    expect(audit).toEqual(['item.created']);
  });

  it('members read movements; nobody reads events', async () => {
    const id = await newItem(5, 4);
    await adjust(id, { mode: 'delta', delta: -1 }, actors.bob.idToken);
    const bob = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    expect((await getDocs(collection(bob, `${A}/stockMovements`))).size).toBe(2);
    await expect(getDocs(collection(bob, `${A}/events`))).rejects.toMatchObject({
      code: 'permission-denied',
    });
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    await expect(getDocs(collection(alice, `${A}/events`))).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });

  it('refusals reach the client by code and write nothing', async () => {
    const id = await newItem(3, null);
    expect(codeOf(await adjust(id, { mode: 'delta', delta: -4 }, actors.bob.idToken))).toBe(
      'NEGATIVE_STOCK_NOT_ALLOWED',
    );
    expect(
      codeOf(
        await adjust(id, { mode: 'set', quantity: 1, expectedQuantity: 2 }, actors.bob.idToken),
      ),
    ).toBe('QUANTITY_CHANGED');
    expect(codeOf(await adjust(id, { mode: 'delta', delta: 0.5 }, actors.bob.idToken))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(await adjust(id, { mode: 'delta', delta: -1 }, actors.carol.idToken))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await manual(id)).toEqual([]);
    expect((await item(id)).quantity).toBe(3);
  });

  it('a retry with the same requestId changes nothing and reports the first movement', async () => {
    const id = await newItem(10, null);
    const requestId = crypto.randomUUID();
    const first = await adjust(id, { mode: 'delta', delta: -3 }, actors.bob.idToken, requestId);
    const again = await adjust(id, { mode: 'delta', delta: -3 }, actors.bob.idToken, requestId);
    expect(again.body.result).toEqual({
      ...(first.body.result as object),
      applied: false,
    });
    expect((await item(id)).quantity).toBe(7);
    expect(await manual(id)).toHaveLength(1);
  });

  it('over the per-user limit: RATE_LIMITED says how long to wait', async () => {
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, writesPerMinutePerUser: 3 } },
    });
    const id = await newItem(10, null); // Alice's call; Bob has his own budget
    const results: CallResult[] = [];
    for (let i = 0; i < 4; i += 1) {
      results.push(await adjust(id, { mode: 'delta', delta: -1 }, actors.bob.idToken));
    }
    const refused = results.at(-1);
    expect(refused?.body.error?.message).toBe('RATE_LIMITED');
    const seconds = (refused?.body.error?.details as { retryAfterSeconds: number })
      .retryAfterSeconds;
    expect(seconds).toBeGreaterThanOrEqual(1);
    expect(seconds).toBeLessThanOrEqual(60);
  });
});

describe('the note (D-086)', () => {
  it('is stored as written on the movement, markup included, and appears in no audit entry or event', async () => {
    const id = await newItem(10, 4);
    const note = 'Spilled <b>two</b> <script>alert(1)</script> & more';
    const requestId = crypto.randomUUID();
    const res = await adjust(id, { mode: 'delta', delta: -6, note }, actors.bob.idToken, requestId);
    expect(res.status).toBe(200);
    // A retry with another note changes nothing.
    await adjust(
      id,
      { mode: 'delta', delta: -6, note: 'Changed my mind' },
      actors.bob.idToken,
      requestId,
    );
    const [movement] = await manual(id);
    expect(movement?.note).toBe(note);
    // Members read it back as it is.
    const bob = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    const read = await getDocs(collection(bob, `${A}/stockMovements`));
    expect(read.docs.map((d) => d.get('note') as unknown)).toContain(note);
    // The change crossed the minimum: an event was written, and like every audit entry it
    // holds no part of the note.
    const events = await adminList(`${A}/events`);
    expect(events).toHaveLength(1);
    const elsewhere = JSON.stringify([events, await adminList(`${A}/auditLog`)]);
    expect(elsewhere).not.toContain('Spilled');
    expect(elsewhere).not.toContain('Changed my mind');
  });

  it('a note over 200 characters, or with control characters, is refused and nothing is written', async () => {
    const id = await newItem(10, null);
    for (const note of ['a'.repeat(201), 'bell\u0007']) {
      expect(codeOf(await adjust(id, { mode: 'delta', delta: -1, note }, actors.bob.idToken))).toBe(
        'INVALID_INPUT',
      );
    }
    expect(await manual(id)).toEqual([]);
  });
});

describe('correctMovement (D-091)', () => {
  const correct = (movementId: string, intendedDelta: number, token: string, note?: string) =>
    call(
      'correctMovement',
      {
        companyId: COMPANY_A,
        movementId,
        requestId: crypto.randomUUID(),
        intendedDelta,
        ...(note === undefined ? {} : { note }),
      },
      token,
    );

  it("a manager corrects an employee's change; the employee reads the correction; one per movement", async () => {
    const id = await newItem(12, null);
    const used = await adjust(id, { mode: 'delta', delta: -5 }, actors.bob.idToken);
    const movementId = (used.body.result as { movementId: string }).movementId;
    // Employees can't correct, not even their own change.
    expect(codeOf(await correct(movementId, -3, actors.bob.idToken, 'Mine'))).toBe(
      'PERMISSION_DENIED',
    );
    // The note is required.
    expect(codeOf(await correct(movementId, -3, actors.alice.idToken))).toBe('INVALID_INPUT');
    const res = await correct(movementId, -3, actors.alice.idToken, 'Recounted the shelf');
    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ newQuantity: 9, delta: 2, applied: true });
    expect(codeOf(await correct(movementId, -4, actors.alice.idToken, 'Again'))).toBe(
      'ALREADY_CORRECTED',
    );
    expect((await item(id)).quantity).toBe(9);

    const bob = env.authenticatedContext(actors.bob.uid, { email_verified: true }).firestore();
    const movements = (await getDocs(collection(bob, `${A}/stockMovements`))).docs.map((d) =>
      stockMovementDocSchema.parse(d.data()),
    );
    expect(movements.find((m) => m.source.type === 'correction')).toMatchObject({
      correctsMovementId: movementId,
      note: 'Recounted the shelf',
      performedBy: actors.alice.uid,
    });
    // A correction appears in no audit entry.
    expect((await adminList(`${A}/auditLog`)).map((e) => e.data['action'])).toEqual([
      'item.created',
    ]);
  });

  it('two managers correct the same movement at once: exactly one wins, the other gets ALREADY_CORRECTED', async () => {
    const id = await newItem(12, null);
    const used = await adjust(id, { mode: 'delta', delta: -5 }, actors.bob.idToken);
    const movementId = (used.body.result as { movementId: string }).movementId;
    const managers = racers.slice(0, 2);
    await seedRaceManagers(env, COMPANY_A, managers);
    // "Used 5" should have been "used 3" (+2, 7 → 9), or "used 1" (+4, 7 → 11).
    const results = await Promise.all([
      correct(movementId, -3, managers[0]?.idToken ?? '', 'Recounted: 3'),
      correct(movementId, -1, managers[1]?.idToken ?? '', 'Recounted: 1'),
    ]);
    const wins = results.filter((r) => r.status === 200);
    expect(wins).toHaveLength(1);
    expect(results.filter((r) => r.status !== 200).map(codeOf)).toEqual(['ALREADY_CORRECTED']);
    const won = wins[0]?.body.result as { newQuantity: number; applied: boolean };
    expect(won.applied).toBe(true);
    expect([9, 11]).toContain(won.newQuantity);
    expect((await item(id)).quantity).toBe(won.newQuantity);

    const corrections = (await adminList(`${A}/stockMovements`))
      .map((m) => stockMovementDocSchema.parse(m.data))
      .filter((m) => m.source.type === 'correction');
    expect(corrections).toHaveLength(1);
    const winner = managers[results.findIndex((r) => r.status === 200)];
    expect(corrections[0]).toMatchObject({
      correctsMovementId: movementId,
      performedBy: winner?.uid,
      newQuantity: won.newQuantity,
    });
  });
});

describe('concurrency (TEST_STRATEGY §6, D-083)', () => {
  it(
    `usage analytics (D-195): ${String(RACERS)} parallel "used 1" at 1.00 give one month with exactly ${String(RACERS)} used and 10.00; the starting quantity counts in none`,
    async () => {
      const id = await newItem(100, null);
      await asAdmin(env, async (db) => {
        await setDoc(doc(db, `${A}/itemCosts/${id}`), {
          unitCostMinor: 100,
          updatedAt: Timestamp.now(),
          updatedBy: actors.alice.uid,
          version: 1,
        });
      });
      const months = async () =>
        (await adminList(`${A}/usageMonths`)).filter((m) => m.data['itemId'] === id);
      expect(await months()).toEqual([]);
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        racers.map((user) => adjust(id, { mode: 'delta', delta: -1 }, user.idToken)),
      );
      expect(results.map((r) => r.status)).toEqual(results.map(() => 200));
      const written = await months();
      expect(written).toHaveLength(1);
      expect(written[0]?.data).toMatchObject({
        used: RACERS,
        received: 0,
        usedCostMinor: RACERS * 100,
        usedUnpriced: 0,
      });
      const costs = (await adminList(`${A}/movementCosts`)).filter((c) => c.data['itemId'] === id);
      expect(costs).toHaveLength(RACERS);
      expect(costs.every((c) => c.data['usedCostMinor'] === 100)).toBe(true);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    `${String(RACERS)} parallel "used 1" on 100: exactly ${String(100 - RACERS)} left, ${String(RACERS)} movements in one unbroken chain`,
    async () => {
      const id = await newItem(100, null);
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        racers.map((user) => adjust(id, { mode: 'delta', delta: -1 }, user.idToken)),
      );
      expect(results.map((r) => r.status)).toEqual(results.map(() => 200));
      expect((await item(id)).quantity).toBe(100 - RACERS);
      const movements = await manual(id);
      expect(movements).toHaveLength(RACERS);
      expect(chainFrom(movements, 100)).toEqual(
        Array.from({ length: RACERS + 1 }, (_, i) => 100 - i),
      );
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'two "used 3" at 4 with negative stock off: one wins, one is refused, 1 is left',
    async () => {
      const id = await newItem(4, null);
      await seedRaceManagers(env, COMPANY_A, racers.slice(0, 2));
      const results = await Promise.all(
        racers.slice(0, 2).map((u) => adjust(id, { mode: 'delta', delta: -3 }, u.idToken)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.map(codeOf).filter(Boolean)).toEqual(['NEGATIVE_STOCK_NOT_ALLOWED']);
      expect((await item(id)).quantity).toBe(1);
      expect(await manual(id)).toHaveLength(1);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'six parallel "used 1" from 12 crossing a minimum of 10: exactly one event, for the crossing movement',
    async () => {
      const id = await newItem(12, 10);
      const users = racers.slice(0, 6);
      await seedRaceManagers(env, COMPANY_A, users);
      await Promise.all(users.map((u) => adjust(id, { mode: 'delta', delta: -1 }, u.idToken)));
      expect(await item(id)).toMatchObject({ quantity: 6, lowStock: true });
      const events = await adminList(`${A}/events`);
      expect(events).toHaveLength(1);
      const crossing = (await manual(id)).find((m) => m.previousQuantity === 11);
      const event = eventDocSchema.parse(events[0]?.data);
      expect(event.type).toBe('item.low_stock');
      const movementId = event.payload['movementId'] as string;
      expect(events[0]?.id).toBe(lowStockEventId(id, movementId));
      const movement = stockMovementDocSchema.parse(
        await adminRead(`${A}/stockMovements/${movementId}`),
      );
      expect(movement).toEqual(crossing);
      expect(event.payload).toMatchObject({ quantity: 10, minQuantity: 10 });
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'a count racing a change: either the count lands first and the change applies on top, or the count is refused',
    async () => {
      const id = await newItem(20, null);
      const [counter, user] = racers;
      await seedRaceManagers(env, COMPANY_A, racers.slice(0, 2));
      const [count, used] = await Promise.all([
        adjust(id, { mode: 'set', quantity: 14, expectedQuantity: 20 }, counter?.idToken ?? ''),
        adjust(id, { mode: 'delta', delta: -1 }, user?.idToken ?? ''),
      ]);
      expect(used.status).toBe(200);
      const quantity = (await item(id)).quantity;
      if (count.status === 200) {
        expect(quantity).toBe(13);
      } else {
        expect(codeOf(count)).toBe('QUANTITY_CHANGED');
        expect(quantity).toBe(19);
      }
      expect(chainFrom(await manual(id), 20).at(-1)).toBe(quantity);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'a double tap (the same requestId twice at once) changes the quantity once',
    async () => {
      const id = await newItem(10, null);
      const requestId = crypto.randomUUID();
      const results = await Promise.all([
        adjust(id, { mode: 'delta', delta: -2 }, actors.bob.idToken, requestId),
        adjust(id, { mode: 'delta', delta: -2 }, actors.bob.idToken, requestId),
      ]);
      // The second is either the retry answer or refused by the per-user limiter (D-066).
      for (const res of results) {
        if (res.status !== 200) expect(codeOf(res)).toBe('RATE_LIMITED');
      }
      expect(results.some((r) => r.status === 200)).toBe(true);
      expect((await item(id)).quantity).toBe(8);
      expect(await manual(id)).toHaveLength(1);
    },
    RACE_TIMEOUT_MS,
  );
});
