import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../functions/src/core/admin';
import {
  runBackfillAnalytics,
  type BackfillAnalyticsIo,
} from '../../functions/src/operator/backfill-analytics';
import { connectAdmin } from '../../functions/src/operator/connect';
import {
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The analytics backfill (D-195 commit 3) against the test emulators: changes made over the wire
 * write their cost and month documents; with those removed, the backfill rebuilds exactly the
 * same documents from the movements and the cost history, and a second run writes nothing.
 */
let env: RulesTestEnvironment;
let actors: Actors;
const A = `companies/${COMPANY_A}`;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  connectAdmin({ mode: 'emulator', project: PROJECT_ID });
  await clearAuth();
  actors = await createActors();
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

let printed: string[] = [];
const io = (): BackfillAnalyticsIo => ({
  env: {
    FIRESTORE_EMULATOR_HOST: `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
  },
  isTty: true,
  print: (line) => printed.push(line),
  prompt: () => Promise.reject(new Error('the emulator never asks')),
  connect: connectAdmin,
  identity: () => Promise.reject(new Error('the emulator never asks for credentials')),
});
const run = async (...extra: string[]) => {
  printed = [];
  return runBackfillAnalytics(['--project', PROJECT_ID, '--company', COMPANY_A, ...extra], io());
};

const ok = (res: { status: number; body: unknown }) => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { result: Record<string, unknown> }).result;
};

/** A collection's documents by ID, without write times, with timestamps as ms. */
async function analytics(name: 'movementCosts' | 'usageMonths') {
  const snapshot = await db().collection(`${A}/${name}`).get();
  return Object.fromEntries(
    snapshot.docs.map((d) => {
      const data: Record<string, unknown> = { ...d.data() };
      delete data['updatedAt'];
      if (data['at'] !== undefined) data['at'] = (data['at'] as { toMillis(): number }).toMillis();
      return [d.id, data];
    }),
  );
}

async function clearAnalytics() {
  for (const name of ['movementCosts', 'usageMonths']) {
    for (const ref of await db().collection(`${A}/${name}`).listDocuments()) await ref.delete();
  }
}

describe('backfill-analytics (D-195 commit 3)', () => {
  it('rebuilds what the live path wrote, exactly; a second run writes nothing', async () => {
    const created = ok(
      await call(
        'createItem',
        {
          companyId: COMPANY_A,
          requestId: crypto.randomUUID(),
          item: {
            name: 'Cyan ink',
            categoryId: null,
            supplierId: null,
            locationId: null,
            unit: { label: 'each' },
            precision: 0,
            quantity: 20,
            minQuantity: null,
            custom: {},
            unitCost: 1250,
          },
        },
        actors.alice.idToken,
      ),
    );
    const itemId = created['id'] as string;
    const adjust = (delta: number, token: string) =>
      call(
        'adjustStock',
        { companyId: COMPANY_A, itemId, requestId: crypto.randomUUID(), mode: 'delta', delta },
        token,
      );
    const used = ok(await adjust(-5, actors.bob.idToken))['movementId'] as string;
    ok(await adjust(3, actors.alice.idToken));
    ok(
      await call(
        'correctMovement',
        {
          companyId: COMPANY_A,
          movementId: used,
          requestId: crypto.randomUUID(),
          intendedDelta: -4,
          note: 'Recounted',
        },
        actors.alice.idToken,
      ),
    );

    const liveCosts = await analytics('movementCosts');
    const liveMonths = await analytics('usageMonths');
    expect(Object.keys(liveCosts)).toHaveLength(3);
    expect(Object.keys(liveMonths)).toHaveLength(1);

    await clearAnalytics();
    expect(await run()).toBe(0);
    expect(printed.at(-1)).toContain('cost documents: would write 3, would delete 0');
    expect(await analytics('movementCosts')).toEqual({});

    expect(await run('--apply')).toBe(0);
    expect(await analytics('movementCosts')).toEqual(liveCosts);
    expect(await analytics('usageMonths')).toEqual(liveMonths);

    expect(await run('--apply')).toBe(0);
    expect(printed.at(-1)).toContain('cost documents: wrote 0, deleted 0, unchanged 3');
    expect(printed.at(-1)).toContain('months: wrote 0, deleted 0, unchanged 1');
    // Counts only: no amount, item or name in what it prints.
    expect(printed.join('\n')).not.toMatch(/1250|6250|Cyan ink|Recounted/);
  });

  it('a month left over from nowhere is deleted; another company is never touched', async () => {
    const stray = `${A}/usageMonths/itemAAAAAAAAAAAAAAA1_2026-01`;
    await db().doc(stray).set({ itemId: 'itemAAAAAAAAAAAAAAA1', month: '2026-01' });
    await db().doc(`companies/${COMPANY_B}/usageMonths/x_2026-01`).set({ itemId: 'x' });
    await db().doc(`${A}/items/itemAAAAAAAAAAAAAAA1`).set({ name: 'Ghost', updatedAt: new Date() });
    expect(await run('--apply')).toBe(0);
    expect((await db().doc(stray).get()).exists).toBe(false);
    expect((await db().doc(`companies/${COMPANY_B}/usageMonths/x_2026-01`).get()).exists).toBe(
      true,
    );
  });

  it('refusals: no project, a project not allowed, a bad company ID', async () => {
    printed = [];
    expect(await runBackfillAnalytics([], io())).toBe(1);
    expect(await runBackfillAnalytics(['--project', 'pilotbin-other'], { ...io(), env: {} })).toBe(
      1,
    );
    expect(await runBackfillAnalytics(['--project', PROJECT_ID, '--company', 'nope'], io())).toBe(
      1,
    );
  });
});
