import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  rangeForRun,
  ROTATION_RANGES,
} from '../../functions/src/features/integrity/service/rotation';
import { PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { itemDoc } from '../support/items';

/**
 * integrityCheck (D-092) on the emulator, through the test-only probe that runs the real service
 * with the real reads: the movement sum (an aggregation), the changed-items query and the
 * document-ID rotation range, archived items included in both, nothing repaired. The emulator
 * does not enforce the composite index; the index guard test and the first cloud run do.
 */
let env: RulesTestEnvironment;
let actors: Actors;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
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

const A = `companies/${COMPANY_A}`;
const today = rangeForRun(Date.now()).range;
const elsewhere = ROTATION_RANGES.find((r) => r !== today) ?? today;
/** A 20-character ID whose first character puts it in `range`. */
const idIn = (range: typeof today, tail: string) =>
  `${range.from ?? '0'}${tail}`
    .replace(/[^A-Za-z0-9]/g, 'x')
    .padEnd(20, 'Q')
    .slice(0, 20);
const OLD = Date.UTC(2026, 0, 1);

async function seedItem(
  id: string,
  fields: { quantity: number; status?: 'active' | 'archived'; recent: boolean },
  deltas: number[],
) {
  await asAdmin(env, async (db) => {
    await setDoc(
      doc(db, `${A}/items/${id}`),
      itemDoc({
        name: `Item ${id}`,
        quantity: fields.quantity,
        status: fields.status ?? 'active',
        updatedAtMs: fields.recent ? Date.now() - 60_000 : OLD,
      }),
    );
    let at = 0;
    for (const [n, delta] of deltas.entries()) {
      await setDoc(
        doc(db, `${A}/stockMovements/mv_${id.slice(0, 15)}${String(n).padStart(5, '0')}`),
        {
          itemId: id,
          itemName: `Item ${id}`,
          unit: 'each',
          previousQuantity: at,
          newQuantity: at + delta,
          delta,
          source: n === 0 ? { type: 'initial' } : { type: 'manual' },
          ...(n === 0 ? {} : { mode: 'delta' }),
          performedBy: actors.alice.uid,
          performedByName: 'Alice Manager',
          requestId: '00000000-0000-4000-8000-000000000001',
          createdAt: Timestamp.fromMillis(OLD + n),
        },
      );
      at += delta;
    }
  });
}

async function check() {
  const res = await call('probeIntegrityCheck', {}, actors.dave.idToken);
  expect(res.status).toBe(200);
  const result = res.body.result as {
    probe: string;
    itemsChecked: number;
    mismatchesConfirmed: number;
    mismatches: Array<{ companyId: string; itemId: string }>;
  };
  expect(result.probe).toBe(PROBE_MARKER);
  return result;
}

describe('integrityCheck over the real reads (D-092)', () => {
  it('finds drift in changed and rotated items, archived ones too; skips the rest; repairs nothing', async () => {
    const ok = idIn(today, 'okInRange');
    const archivedDrift = idIn(today, 'archDrift');
    const notToday = idIn(elsewhere, 'oldDrift');
    const changedArchived = idIn(elsewhere, 'chArch');
    const orphan = idIn(elsewhere, 'orphan');
    await seedItem(ok, { quantity: 7, recent: false }, [10, -3]); // sum 7: fine
    await seedItem(archivedDrift, { quantity: 9, status: 'archived', recent: false }, [10]);
    await seedItem(notToday, { quantity: 1, recent: false }, [5]); // drifted, but not today
    await seedItem(changedArchived, { quantity: 2, status: 'archived', recent: true }, [4, -1]);
    await seedItem(orphan, { quantity: 4, recent: true }, []); // no movements at all

    const result = await check();
    expect(result.mismatches.map((m) => m.itemId).sort()).toEqual(
      [archivedDrift, changedArchived, orphan].sort(),
    );
    expect(result.mismatches.every((m) => m.companyId === COMPANY_A)).toBe(true);
    expect(result.itemsChecked).toBe(4); // ok, archivedDrift, changedArchived, orphan

    // Report-only: every item is exactly as it was.
    let quantities: Record<string, unknown> = {};
    await asAdmin(env, async (db) => {
      const snapshot = await getDocs(collection(db, `${A}/items`));
      quantities = Object.fromEntries(snapshot.docs.map((d) => [d.id, d.get('quantity')]));
    });
    expect(quantities).toEqual({
      [ok]: 7,
      [archivedDrift]: 9,
      [notToday]: 1,
      [changedArchived]: 2,
      [orphan]: 4,
    });
  });

  it('items changed through the callables match their movements', async () => {
    const created = await call(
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
          quantity: 12,
          minQuantity: null,
          custom: {},
        },
      },
      actors.alice.idToken,
    );
    const itemId = (created.body.result as { id: string }).id;
    for (const delta of [-2, 5, -1]) {
      await call(
        'adjustStock',
        { companyId: COMPANY_A, itemId, requestId: crypto.randomUUID(), mode: 'delta', delta },
        actors.bob.idToken,
      );
    }
    const result = await check();
    expect(result.itemsChecked).toBeGreaterThanOrEqual(1);
    expect(result.mismatchesConfirmed).toBe(0);
  });
});
