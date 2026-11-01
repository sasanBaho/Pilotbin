import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  allItemListShapes,
  ITEM_COUNT_KINDS,
  itemListRequestSchema,
  itemQuerySpecs,
} from '@pilotbin/shared';
import {
  doc,
  getAggregateFromServer,
  getCountFromServer,
  getDocs,
  setDoc,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  chipsFor,
  historyPlan,
  historyQuery,
} from '../../apps/web/features/items/history/history-sources';
import {
  itemCountQuery,
  lowStockListQuery,
  openRequestsQuery,
  recentMovementsQuery,
} from '../../apps/web/features/dashboard/queries/dashboard-query';
import { answerMovementsQuery } from '../../apps/web/features/confirm/api/answer-query';
import { copyNamesQuery } from '../../apps/web/features/items/queries/copy-names-query';
import {
  openRequestCountQuery,
  requestAnswersCountQuery,
} from '../../apps/web/features/notifications/queries/notification-query';
import { USAGE_SUMS, usageQuery } from '../../apps/web/features/items/queries/usage-query';
import {
  restockReportsQuery,
  restockStepsQuery,
} from '../../apps/web/features/items/history/restock-source';
import { itemQuery } from '../../apps/web/features/items/queries/item-pages';
import { COMPANY_A, COMPANY_B, createActors, seedTenants, type Actors } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { itemId, seedItems } from '../support/items';

/**
 * Every item-list query shape (D-076), built by the web's own query builder on
 * companies/A/items: a member of A may run each one; a member of another company, a removed
 * member, an outsider and a signed-out visitor may run none (rules v3, members read).
 */
let env: RulesTestEnvironment;
let actors: Actors;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await env.clearFirestore();
  await clearAuth();
  actors = await createActors();
  await seedTenants(env, actors);
  await seedItems(env, COMPANY_A, [{ id: itemId('x1'), name: 'Primer', sku: 'PR-1' }]);
});

afterAll(async () => {
  await env.cleanup();
});

const specs = allItemListShapes().flatMap((shape) =>
  itemQuerySpecs(itemListRequestSchema.parse(shape)).map((spec) => ({
    label: `${JSON.stringify(shape)} ${spec.branch}`,
    spec,
  })),
);

/** The test SDK's Firestore is the modular one at runtime; its type is the compat wrapper. */
const db = (uid: string | null) =>
  (uid === null
    ? env.unauthenticatedContext()
    : env.authenticatedContext(uid, { email_verified: true })
  ).firestore() as unknown as Firestore;

describe('item list queries are company-scoped (D-076)', () => {
  it(`covers every shape (${String(specs.length)} queries)`, () => {
    expect(specs.length).toBeGreaterThanOrEqual(52);
  });

  it.each(specs)('$label', async ({ spec }) => {
    await expect(getDocs(itemQuery(db(actors.bob.uid), COMPANY_A, spec))).resolves.toBeDefined();
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(getDocs(itemQuery(db(outsider), COMPANY_A, spec))).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
  });
});

describe('the copy-name lookup is company-scoped (D-098)', () => {
  it('any active member runs it; nobody else', async () => {
    const found = await getDocs(copyNamesQuery(db(actors.bob.uid), COMPANY_A, 'Primer'));
    expect(found.size).toBe(0);
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(
        getDocs(copyNamesQuery(db(outsider), COMPANY_A, 'Primer')),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });
});

/**
 * Every History filter shape (D-100), built by the web's own builder: the employee runs the
 * movement shapes and is refused every audit shape (the audit log is managers only); the manager
 * runs all of them; nobody outside the company runs any.
 */
describe('History filter queries are allowed exactly as the rules intend (D-100)', () => {
  const shapes = [true, false].flatMap((isManager) =>
    chipsFor(true).flatMap((chip) =>
      [null, 'someone'].flatMap((mine) =>
        [null, { from: 0, to: Date.now() }].flatMap((range) =>
          historyPlan(itemId('x1'), isManager, { chip: chip, mine, range }).map((plan) => ({
            label: `${isManager ? 'manager' : 'employee'} ${chip}${mine === null ? '' : ' mine'}${range === null ? '' : ' dates'} ${plan.source}`,
            plan,
          })),
        ),
      ),
    ),
  );

  it('covers both sources', () => {
    expect(shapes.filter((s) => s.plan.source === 'audit').length).toBeGreaterThan(0);
    expect(shapes.filter((s) => s.plan.source === 'movements').length).toBeGreaterThan(0);
  });

  it.each(shapes)('$label', async ({ plan }) => {
    const manager = getDocs(historyQuery(db(actors.alice.uid), COMPANY_A, plan));
    await expect(manager).resolves.toBeDefined();
    const employee = getDocs(historyQuery(db(actors.bob.uid), COMPANY_A, plan));
    if (plan.source === 'movements') await expect(employee).resolves.toBeDefined();
    else await expect(employee).rejects.toMatchObject({ code: 'permission-denied' });
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(getDocs(historyQuery(db(outsider), COMPANY_A, plan))).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
  });
});

/**
 * The restock steps in an item's History (D-137), built by the web's own queries: the item's
 * reports newest first (with and without the dates' end, and after a cursor's place) and one
 * report's steps. Every member runs them; nobody outside the company does.
 */
describe("History's restock steps are members only (D-137)", () => {
  const shapes = [
    {
      label: 'reports',
      run: (d: ReturnType<typeof db>) => restockReportsQuery(d, COMPANY_A, itemId('x1'), null),
    },
    {
      label: 'reports before a date',
      run: (d: ReturnType<typeof db>) =>
        restockReportsQuery(d, COMPANY_A, itemId('x1'), Date.now()),
    },
    {
      label: "a report's steps",
      run: (d: ReturnType<typeof db>) => restockStepsQuery(d, COMPANY_A, 'reportAAAAAAAAAAAAAA1'),
    },
  ];

  it.each(shapes)('$label', async ({ run }) => {
    for (const member of [actors.alice.uid, actors.bob.uid]) {
      await expect(getDocs(run(db(member)))).resolves.toBeDefined();
    }
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(getDocs(run(db(outsider)))).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });
});

/** The Usage card's aggregation (D-101): every member of the company may run it; nobody else. */
describe('the usage sums are company-scoped (D-101)', () => {
  it('a manager and an employee run it; outsiders are refused', async () => {
    const period = { from: 0, to: Date.now() + 86_400_000 };
    for (const member of [actors.alice.uid, actors.bob.uid]) {
      const totals = await getAggregateFromServer(
        usageQuery(db(member), COMPANY_A, itemId('x1'), period),
        USAGE_SUMS,
      );
      // The seeded item's movements carry no usage: nothing counts.
      expect(totals.data()).toEqual({ used: 0, received: 0, countedLower: 0, countedHigher: 0 });
    }
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(
        getAggregateFromServer(
          usageQuery(db(outsider), COMPANY_A, itemId('x1'), period),
          USAGE_SUMS,
        ),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });
});

/**
 * The dashboard (D-116): every member runs the three item counts, built by the web's own
 * builder, and gets the fixtures' numbers; the open-requests list is the manager's alone; nobody
 * outside the company runs any.
 */
describe('the dashboard counts are company-scoped and count what the lists show (D-116)', () => {
  beforeAll(async () => {
    // With x1 (Primer, 10, no minimum): 6 active, 2 flagged low (one at 0, which counts only as
    // out, D-121), 3 out (0, 0 and
    // below 0). Archived ones, low and out, count nowhere.
    await seedItems(env, COMPANY_A, [
      { id: itemId('dashOk'), name: 'Dash ok', quantity: 9, minQuantity: 2 },
      { id: itemId('dashLow'), name: 'Dash low', quantity: 2, minQuantity: 5 },
      { id: itemId('dashOutMin'), name: 'Dash out with a minimum', quantity: 0, minQuantity: 3 },
      { id: itemId('dashOutNoMin'), name: 'Dash out, no minimum', quantity: 0 },
      { id: itemId('dashBelow'), name: 'Dash below zero', quantity: -2 },
      {
        id: itemId('dashOld1'),
        name: 'Dash old low',
        quantity: 1,
        minQuantity: 5,
        status: 'archived',
      },
      { id: itemId('dashOld2'), name: 'Dash old out', quantity: 0, status: 'archived' },
    ]);
    await env.withSecurityRulesDisabled(async (context) => {
      const at = Timestamp.fromMillis(Date.UTC(2026, 9, 1));
      await setDoc(doc(context.firestore(), `companies/${COMPANY_A}/confirmRequests/dashOpen1`), {
        status: 'open',
        remaining: 1,
        createdAt: at,
        updatedAt: at,
        confirmRequestId: 'dashOpen1',
        audienceKeys: ['everyone'],
      });
    });
  });

  it("a manager and an employee get the fixtures' numbers", async () => {
    for (const member of [actors.alice.uid, actors.bob.uid]) {
      const counts: Record<string, number> = {};
      for (const kind of ITEM_COUNT_KINDS) {
        const snapshot = await getCountFromServer(itemCountQuery(db(member), COMPANY_A, kind));
        counts[kind] = snapshot.data().count;
      }
      // The item at 0 with a minimum counts only as out (D-121).
      expect(counts).toEqual({ active: 6, low: 1, out: 3 });
    }
  });

  it('nobody outside the company counts', async () => {
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      for (const kind of ITEM_COUNT_KINDS) {
        await expect(
          getCountFromServer(itemCountQuery(db(outsider), COMPANY_A, kind)),
        ).rejects.toMatchObject({ code: 'permission-denied' });
      }
    }
  });

  it('the open requests: the manager lists them; the employee and outsiders are refused', async () => {
    const listed = await getDocs(openRequestsQuery(db(actors.alice.uid), COMPANY_A));
    expect(listed.docs.map((d) => d.id)).toContain('dashOpen1');
    for (const other of [actors.bob.uid, actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(getDocs(openRequestsQuery(db(other), COMPANY_A))).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
  });

  it("the bell's open-requests count (D-118): the manager counts them; nobody else", async () => {
    const counted = await getCountFromServer(
      openRequestCountQuery(db(actors.alice.uid), COMPANY_A),
    );
    // As many as the manager's list holds.
    const listed = await getDocs(openRequestsQuery(db(actors.alice.uid), COMPANY_A));
    expect(counted.data().count).toBe(listed.size);
    expect(counted.data().count).toBeGreaterThanOrEqual(1);
    for (const other of [actors.bob.uid, actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(
        getCountFromServer(openRequestCountQuery(db(other), COMPANY_A)),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });

  it("the bell's requests with new answers (D-121): the manager counts them; nobody else", async () => {
    const counted = await getCountFromServer(
      requestAnswersCountQuery(db(actors.alice.uid), COMPANY_A, Date.UTC(2026, 8, 1)),
    );
    expect(counted.data().count).toBeGreaterThanOrEqual(1);
    const later = await getCountFromServer(
      requestAnswersCountQuery(db(actors.alice.uid), COMPANY_A, Date.UTC(2030, 0, 1)),
    );
    expect(later.data().count).toBe(0);
    for (const other of [actors.bob.uid, actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(
        getCountFromServer(requestAnswersCountQuery(db(other), COMPANY_A, 0)),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });

  it('the low-stock list: active low items, out of stock too, lowest first; members only', async () => {
    for (const member of [actors.alice.uid, actors.bob.uid]) {
      const listed = await getDocs(lowStockListQuery(db(member), COMPANY_A));
      // The out-of-stock one is listed too (marked Out), though the card counts it only as out.
      expect(listed.docs.map((d): unknown => d.get('name'))).toEqual([
        'Dash out with a minimum',
        'Dash low',
      ]);
    }
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(getDocs(lowStockListQuery(db(outsider), COMPANY_A))).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
  });

  it("recent activity: this company's latest 10 movements, newest first; members only", async () => {
    await env.withSecurityRulesDisabled(async (context) => {
      const admin = context.firestore();
      for (let i = 0; i < 12; i += 1) {
        await setDoc(
          doc(admin, `companies/${COMPANY_A}/stockMovements/dashMove${String(i).padStart(2, '0')}`),
          {
            itemId: 'x',
            createdAt: Timestamp.fromMillis(Date.UTC(2026, 9, 2) + i * 60_000),
          },
        );
      }
      await setDoc(doc(admin, `companies/${COMPANY_B}/stockMovements/otherCompanyMove`), {
        itemId: 'x',
        createdAt: Timestamp.fromMillis(Date.UTC(2027, 0, 1)),
      });
    });
    for (const member of [actors.alice.uid, actors.bob.uid]) {
      const listed = await getDocs(recentMovementsQuery(db(member), COMPANY_A));
      expect(listed.docs.map((d) => d.id)).toEqual(
        Array.from({ length: 10 }, (_, i) => `dashMove${String(11 - i).padStart(2, '0')}`),
      );
    }
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(getDocs(recentMovementsQuery(db(outsider), COMPANY_A))).rejects.toMatchObject({
        code: 'permission-denied',
      });
    }
  });

  it("a request's answers by movement ID (D-121): this company's only; members only", async () => {
    const ids = ['dashMove03', 'dashMove07', 'otherCompanyMove'];
    for (const member of [actors.alice.uid, actors.bob.uid]) {
      const found = await getDocs(answerMovementsQuery(db(member), COMPANY_A, ids));
      expect(found.docs.map((d) => d.id).sort()).toEqual(['dashMove03', 'dashMove07']);
    }
    for (const outsider of [actors.carol.uid, actors.eve.uid, actors.dave.uid, null]) {
      await expect(
        getDocs(answerMovementsQuery(db(outsider), COMPANY_A, ids)),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    }
  });
});
