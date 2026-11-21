import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  addDays,
  leaderboardDocSchema,
  previousMonth,
  thanksDocSchema,
  usageMonthKey,
  zonedDayKey,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  createActors,
  createRaceUsers,
  seedMember,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

/**
 * The monthly leaderboard over the wire (D-201): an employee's saved stock changes score in the
 * stock transactions (Update, count, delivery), a manager's and a retry's don't; the month rolls
 * over in the same write; parallel changes all score; sendThanks and dismissThanks with their
 * refusals; removing or promoting a member takes them off the board.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let racers: TestUser[];
const RACERS = 6;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  racers = await createRaceUsers(RACERS, 'leader-racer');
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
const MONTH = usageMonthKey(Date.now(), TZ);
const LAST = previousMonth(MONTH);
const codeOf = (res: CallResult) => res.body.error?.message;
/** For the tests that make the first call of several functions (cold workers on CI). */
const COLD_CALLS_TIMEOUT_MS = 60_000;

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
const score = async (uid: string) => {
  const data = await adminRead(`${A}/leaderboard/${uid}`);
  return data === undefined ? undefined : leaderboardDocSchema.parse(data);
};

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

const adjust = (
  itemId: string,
  change: Record<string, unknown>,
  token: string = actors.bob.idToken,
  requestId: string = crypto.randomUUID(),
) => call('adjustStock', { companyId: COMPANY_A, itemId, requestId, ...change }, token);

/** A leaderboard document as the stock transactions write it. */
async function seedScore(
  uid: string,
  name: string,
  fields: { month: string; points: number; at: number; prev?: { month: string; points: number } },
) {
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, `${A}/leaderboard/${uid}`), {
      uid,
      name,
      month: fields.month,
      points: fields.points,
      lastPointAt: Timestamp.fromMillis(fields.at),
      prevMonth: fields.prev?.month ?? null,
      prevPoints: fields.prev?.points ?? 0,
      prevLastPointAt: fields.prev === undefined ? null : Timestamp.fromMillis(fields.at - DAY),
      updatedAt: Timestamp.now(),
    });
  });
}

const thank = (
  toUid: string,
  token: string = actors.alice.idToken,
  extra: Record<string, unknown> = {},
) =>
  call(
    'sendThanks',
    {
      companyId: COMPANY_A,
      requestId: crypto.randomUUID(),
      toUid,
      message: 'Thank you for keeping the shelves right!',
      ...extra,
    },
    token,
  );

describe('scoring in the stock transactions', () => {
  it(
    "an employee's Update and count each score, the same item twice included; a manager's, a retry's and a refused one don't",
    async () => {
      const id = await newItem(10);
      expect(await score(actors.bob.uid)).toBeUndefined();
      // The owner's example: 10 → 7, then 7 → 6 the same day: 2 points.
      expect((await adjust(id, { mode: 'delta', delta: -3 })).status).toBe(200);
      const requestId = crypto.randomUUID();
      expect((await adjust(id, { mode: 'set', quantity: 6 }, undefined, requestId)).status).toBe(
        200,
      );
      expect((await adjust(id, { mode: 'set', quantity: 6 }, undefined, requestId)).status).toBe(
        200,
      );
      expect(codeOf(await adjust(id, { mode: 'delta', delta: -100 }))).toBe(
        'NEGATIVE_STOCK_NOT_ALLOWED',
      );
      expect((await adjust(id, { mode: 'delta', delta: 5 }, actors.alice.idToken)).status).toBe(
        200,
      );
      expect(await score(actors.bob.uid)).toMatchObject({
        uid: actors.bob.uid,
        name: 'Bob Employee',
        month: MONTH,
        points: 2,
        prevMonth: null,
        prevPoints: 0,
        prevLastPointAt: null,
      });
      expect(await score(actors.alice.uid)).toBeUndefined();
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it(
    'receiving a delivery scores; closing an order without stock does not',
    async () => {
      const id = await newItem(0);
      const report = await call(
        'reportLowStock',
        { companyId: COMPANY_A, itemId: id, requestId: crypto.randomUUID() },
        actors.alice.idToken,
      );
      expect(report.status, JSON.stringify(report.body)).toBe(200);
      const rid = (report.body.result as { purchaseRequestId: string }).purchaseRequestId;
      const ordered = await call(
        'markOrdered',
        {
          companyId: COMPANY_A,
          requestId: crypto.randomUUID(),
          target: { kind: 'requests', lines: [{ purchaseRequestId: rid }] },
          expectedArrivalDate: addDays(zonedDayKey(Date.now(), TZ), 7),
        },
        actors.alice.idToken,
      );
      expect(ordered.status, JSON.stringify(ordered.body)).toBe(200);
      const receive = (quantity: number, complete: boolean) =>
        call(
          'receiveItem',
          {
            companyId: COMPANY_A,
            purchaseRequestId: rid,
            requestId: crypto.randomUUID(),
            quantity,
            complete,
          },
          actors.bob.idToken,
        );
      expect((await receive(4, false)).status).toBe(200);
      expect((await score(actors.bob.uid))?.points).toBe(1);
      expect((await receive(0, true)).status).toBe(200);
      expect((await score(actors.bob.uid))?.points).toBe(1);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it('the first point of a month keeps the month before as prev; an older month is dropped', async () => {
    const id = await newItem(50);
    const at = Date.now() - 20 * DAY;
    await seedScore(actors.bob.uid, 'Bob', { month: LAST, points: 42, at });
    expect((await adjust(id, { mode: 'delta', delta: -1 })).status).toBe(200);
    const rolled = await score(actors.bob.uid);
    expect(rolled).toMatchObject({ month: MONTH, points: 1, prevMonth: LAST, prevPoints: 42 });
    expect(rolled?.prevLastPointAt?.toMillis()).toBe(at);

    await seedScore(actors.bob.uid, 'Bob', { month: previousMonth(LAST), points: 9, at });
    expect((await adjust(id, { mode: 'delta', delta: -1 })).status).toBe(200);
    expect(await score(actors.bob.uid)).toMatchObject({
      month: MONTH,
      points: 1,
      prevMonth: null,
      prevPoints: 0,
    });
  });
});

describe('concurrency (TEST_STRATEGY §6)', () => {
  it(
    'one employee’s parallel changes on different items all score',
    async () => {
      const ids = await Promise.all([1, 2, 3, 4, 5].map((n) => newItem(10, `Ink ${String(n)}`)));
      const results = await Promise.all(ids.map((id) => adjust(id, { mode: 'delta', delta: -1 })));
      expect(results.map((r) => r.status)).toEqual(ids.map(() => 200));
      expect((await score(actors.bob.uid))?.points).toBe(ids.length);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    `${String(RACERS)} employees changing the same item at once: one point each`,
    async () => {
      const id = await newItem(100);
      await asAdmin(env, async (db) => {
        for (const [i, user] of racers.entries()) {
          await seedMember(db, COMPANY_A, user, `Racer ${String(i)}`, 'employee');
        }
      });
      const results = await Promise.all(
        racers.map((user) => adjust(id, { mode: 'delta', delta: -1 }, user.idToken)),
      );
      expect(results.map((r) => r.status)).toEqual(racers.map(() => 200));
      const board = (await adminList(`${A}/leaderboard`)).map((d) =>
        leaderboardDocSchema.parse(d.data),
      );
      expect(board).toHaveLength(RACERS);
      expect(board.every((d) => d.points === 1 && d.month === MONTH)).toBe(true);
    },
    RACE_TIMEOUT_MS,
  );
});

describe('sendThanks', () => {
  beforeEach(async () => {
    // Last month: Bob led (still in that month); Dana moved on with fewer.
    await asAdmin(env, async (db) => {
      await seedMember(db, COMPANY_A, actors.dave, 'Dana', 'employee');
    });
    await seedScore(actors.bob.uid, 'Bob', { month: LAST, points: 30, at: Date.now() - 20 * DAY });
    await seedScore(actors.dave.uid, 'Dana', {
      month: MONTH,
      points: 2,
      at: Date.now(),
      prev: { month: LAST, points: 12 },
    });
  });

  it(
    "a manager thanks last month's leader once: the thank-you, an audit entry without the message",
    async () => {
      const res = await thank(actors.bob.uid, undefined, { reward: 'Lunch on us' });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.result).toEqual({ sent: true });
      const thanks = thanksDocSchema.parse(await adminRead(`${A}/thanks/${actors.bob.uid}`));
      expect(thanks).toMatchObject({
        toUid: actors.bob.uid,
        month: LAST,
        points: 30,
        fromUid: actors.alice.uid,
        message: 'Thank you for keeping the shelves right!',
        reward: 'Lunch on us',
        dismissedAt: null,
      });
      const audit = (await adminList(`${A}/auditLog`)).filter(
        (e) => e.data['action'] === 'leaderboard.thanked',
      );
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit[0]?.data)).not.toContain('shelves');
      expect(audit[0]?.data['metadata']).toEqual({ month: LAST, points: 30, reward: true });

      // A second one, by anyone, changes nothing.
      expect((await thank(actors.bob.uid)).body.result).toEqual({ sent: false });
      expect(await adminList(`${A}/thanks`)).toHaveLength(1);
    },
    COLD_CALLS_TIMEOUT_MS,
  );

  it('the leader is worked out on the server: anyone else is NOT_MONTHLY_LEADER', async () => {
    expect(codeOf(await thank(actors.dave.uid))).toBe('NOT_MONTHLY_LEADER');
    expect(codeOf(await thank(actors.alice.uid))).toBe('NOT_MONTHLY_LEADER');
    expect(await adminList(`${A}/thanks`)).toEqual([]);
  });

  it('a leader removed since is NOT_MONTHLY_LEADER', async () => {
    await asAdmin(env, async (db) => {
      await seedMember(db, COMPANY_A, actors.bob, 'Bob', 'employee', 'removed');
    });
    expect(codeOf(await thank(actors.bob.uid))).toBe('NOT_MONTHLY_LEADER');
  });

  it('refusals: an employee, another company, signed out, bad input, a read-only company', async () => {
    expect(codeOf(await thank(actors.bob.uid, actors.bob.idToken))).toBe('PERMISSION_DENIED');
    expect(codeOf(await thank(actors.bob.uid, actors.carol.idToken))).toBe('PERMISSION_DENIED');
    expect(
      codeOf(
        await call('sendThanks', {
          companyId: COMPANY_A,
          requestId: crypto.randomUUID(),
          toUid: actors.bob.uid,
          message: 'Thanks!',
        }),
      ),
    ).toBe('UNAUTHENTICATED');
    expect(codeOf(await thank(actors.bob.uid, undefined, { message: '' }))).toBe('INVALID_INPUT');
    expect(codeOf(await thank(actors.bob.uid, undefined, { reward: 'x'.repeat(61) }))).toBe(
      'INVALID_INPUT',
    );
    expect(codeOf(await thank(actors.bob.uid, undefined, { points: 999 }))).toBe('INVALID_INPUT');
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - DAY),
    });
    expect(codeOf(await thank(actors.bob.uid))).toBe('ENTITLEMENT_READ_ONLY');
    expect(await adminList(`${A}/thanks`)).toEqual([]);
  });
});

describe('dismissThanks', () => {
  it('only the person thanked closes their own; again, or with none, changes nothing', async () => {
    await seedScore(actors.bob.uid, 'Bob', { month: LAST, points: 30, at: Date.now() - 20 * DAY });
    expect((await thank(actors.bob.uid)).status).toBe(200);
    const dismiss = (token: string) => call('dismissThanks', { companyId: COMPANY_A }, token);
    // A manager's own thank-you doesn't exist: Bob's stays open.
    expect((await dismiss(actors.alice.idToken)).body.result).toEqual({ changed: false });
    expect((await adminRead(`${A}/thanks/${actors.bob.uid}`))?.['dismissedAt']).toBeNull();
    expect((await dismiss(actors.bob.idToken)).body.result).toEqual({ changed: true });
    expect((await adminRead(`${A}/thanks/${actors.bob.uid}`))?.['dismissedAt']).not.toBeNull();
    expect((await dismiss(actors.bob.idToken)).body.result).toEqual({ changed: false });
    expect(codeOf(await dismiss(actors.carol.idToken))).toBe('PERMISSION_DENIED');
  });
});

describe('members leaving the board', () => {
  it('removing an employee deletes their points and thank-you; a promotion deletes their points', async () => {
    await seedScore(actors.bob.uid, 'Bob', { month: LAST, points: 30, at: Date.now() - 20 * DAY });
    expect((await thank(actors.bob.uid)).status).toBe(200);
    const removed = await call(
      'removeMember',
      { companyId: COMPANY_A, uid: actors.bob.uid },
      actors.alice.idToken,
    );
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await score(actors.bob.uid)).toBeUndefined();
    expect(await adminRead(`${A}/thanks/${actors.bob.uid}`)).toBeUndefined();

    await asAdmin(env, async (db) => {
      await seedMember(db, COMPANY_A, actors.dave, 'Dana', 'employee');
    });
    await seedScore(actors.dave.uid, 'Dana', { month: MONTH, points: 3, at: Date.now() });
    const promoted = await call(
      'updateMemberRole',
      { companyId: COMPANY_A, uid: actors.dave.uid, role: 'manager' },
      actors.alice.idToken,
    );
    expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
    expect(await score(actors.dave.uid)).toBeUndefined();
  });
});
