import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { uniqGuardDocSchema } from '@pilotbin/shared';
import { collection, doc, getDocs, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Uniqueness guards (D-072) on the emulator, through the test-only probeNameClaim, which creates
 * or renames a category with the real reserveUnique inside a real transaction.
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
});

const claim = (name: string, extra: Record<string, unknown> = {}, companyId = COMPANY_A) =>
  call(
    'probeNameClaim',
    { companyId, name, ...extra },
    (companyId === COMPANY_A ? actors.alice : actors.carol).idToken,
  );
const idOf = (res: Awaited<ReturnType<typeof claim>>) =>
  (res.body.result as { categoryId: string }).categoryId;

async function list(path: string) {
  let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}

describe('uniqueness guards over the wire', () => {
  it('ten parallel claims of one name (any case or spacing): exactly one wins', async () => {
    const names = [
      'Paint',
      'paint',
      'PAINT',
      ' Paint ',
      'Paint',
      'pAint',
      'PAINT ',
      'paint',
      'Paint',
      '  paint',
    ];
    const results = await Promise.all(names.map((name) => claim(name)));
    const won = results.filter((r) => r.status === 200);
    expect(won).toHaveLength(1);
    for (const lost of results.filter((r) => r.status !== 200)) {
      expect(lost.body.error?.message).toBe('NAME_TAKEN');
    }
    expect(await list(`companies/${COMPANY_A}/categories`)).toHaveLength(1);
    const guards = await list(`companies/${COMPANY_A}/uniq`);
    expect(guards).toHaveLength(1);
    // The guard holds only its kind and entry; the name is not in it or in its ID.
    const [guard] = guards;
    expect(uniqGuardDocSchema.parse(guard?.data)).toMatchObject({
      kind: 'category',
      refId: idOf(won[0] as never),
    });
    expect(guard?.id).toMatch(/^category_[0-9a-f]{64}$/);
    expect(JSON.stringify(guard)).not.toMatch(/paint/i);
  });

  it('an archived entry still reserves its name: NAME_TAKEN_ARCHIVED (D-072)', async () => {
    const first = await claim('Brushes');
    await asAdmin(env, (db) =>
      updateDoc(doc(db, `companies/${COMPANY_A}/categories/${idOf(first)}`), {
        status: 'archived',
      }),
    );
    expect((await claim('brushes')).body.error?.message).toBe('NAME_TAKEN_ARCHIVED');
  });

  it('a rename frees the old name and takes the new one; a case-only rename is no change', async () => {
    const first = await claim('Rollers');
    const id = idOf(first);
    expect((await claim('Rollers & trays', { categoryId: id })).status).toBe(200);
    expect((await claim('Rollers')).status).toBe(200);
    expect((await claim('ROLLERS & TRAYS', { categoryId: id })).status).toBe(200);
    expect(await list(`companies/${COMPANY_A}/uniq`)).toHaveLength(2);
  });

  it('two companies may use the same name', async () => {
    expect((await claim('Paint')).status).toBe(200);
    expect((await claim('Paint', {}, COMPANY_B)).status).toBe(200);
  });

  it('nobody reads a guard, not even a manager of the company', async () => {
    await claim('Paint');
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    await expect(getDocs(collection(alice, `companies/${COMPANY_A}/uniq`))).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
});
