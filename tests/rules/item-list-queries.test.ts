import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { allItemListShapes, itemListRequestSchema, itemQuerySpecs } from '@pilotbin/shared';
import { getDocs, type Firestore } from 'firebase/firestore';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { copyNamesQuery } from '../../apps/web/features/items/queries/copy-names-query';
import { itemQuery } from '../../apps/web/features/items/queries/item-pages';
import { COMPANY_A, createActors, seedTenants, type Actors } from '../support/actors';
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
    expect(specs.length).toBeGreaterThanOrEqual(48);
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
