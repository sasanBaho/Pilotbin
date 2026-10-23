import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { uniqGuardDocSchema } from '@pilotbin/shared';
import { collection, getDocs } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  createRaceUsers,
  seedRaceManagers,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

/**
 * Uniqueness guards (D-072) on the emulator, through the reference-data callables (D-073), which
 * reserve names with the real reserveUnique inside their transactions.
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
  racers = await createRaceUsers(10, 'uniq-racer');
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

const token = (companyId: string) =>
  (companyId === COMPANY_A ? actors.alice : actors.carol).idToken;
const create = (name: string, companyId = COMPANY_A, idToken = token(companyId)) =>
  call(
    'createReferenceEntry',
    { companyId, requestId: crypto.randomUUID(), entry: { kind: 'category', name } },
    idToken,
  );
const rename = (id: string, name: string, expectedVersion: number) =>
  call(
    'updateReferenceEntry',
    { companyId: COMPANY_A, kind: 'category', id, expectedVersion, changes: { name } },
    token(COMPANY_A),
  );
const idOf = (res: Awaited<ReturnType<typeof create>>) => (res.body.result as { id: string }).id;

async function list(path: string) {
  let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}

describe('uniqueness guards over the wire', () => {
  it(
    'ten parallel creates of one name (any case or spacing): exactly one wins',
    async () => {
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
      // Ten managers at once, so the race is on the name guard, not one user's rate counter.
      await seedRaceManagers(env, COMPANY_A, racers);
      const results = await Promise.all(
        names.map((name, i) => create(name, COMPANY_A, racers[i]?.idToken)),
      );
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
    },
    RACE_TIMEOUT_MS,
  );

  it('an archived entry still reserves its name: NAME_TAKEN_ARCHIVED (D-072)', async () => {
    const first = await create('Brushes');
    const archived = await call(
      'archiveReferenceEntry',
      { companyId: COMPANY_A, kind: 'category', id: idOf(first) },
      token(COMPANY_A),
    );
    expect(archived.body.result).toEqual({ changed: true });
    expect((await create('brushes')).body.error?.message).toBe('NAME_TAKEN_ARCHIVED');
  });

  it('a rename frees the old name and takes the new one; a case-only rename keeps the guard', async () => {
    const id = idOf(await create('Rollers'));
    expect((await rename(id, 'Rollers & trays', 1)).status).toBe(200);
    expect((await create('Rollers')).status).toBe(200);
    expect((await rename(id, 'ROLLERS & TRAYS', 2)).status).toBe(200);
    expect(await list(`companies/${COMPANY_A}/uniq`)).toHaveLength(2);
  });

  it('two parallel renames onto one free name: exactly one wins', async () => {
    const a = idOf(await create('Left'));
    const b = idOf(await create('Right'));
    const results = await Promise.all([rename(a, 'Middle', 1), rename(b, 'middle', 1)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await list(`companies/${COMPANY_A}/uniq`)).toHaveLength(2);
  });

  it('two companies may use the same name', async () => {
    expect((await create('Paint')).status).toBe(200);
    expect((await create('Paint', COMPANY_B)).status).toBe(200);
  });

  it('nobody reads a guard, not even a manager of the company', async () => {
    await create('Paint');
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    await expect(getDocs(collection(alice, `companies/${COMPANY_A}/uniq`))).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
});
