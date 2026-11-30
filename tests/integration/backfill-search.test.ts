import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { nameWords } from '@pilotbin/shared';
import { deleteField, doc, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../functions/src/core/admin';
import {
  runBackfillSearch,
  type BackfillSearchIo,
} from '../../functions/src/operator/backfill-search';
import { connectAdmin } from '../../functions/src/operator/connect';
import { asAdmin, COMPANY_A, createActors, seedTenants } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { itemId, seedItems } from '../support/items';

/**
 * The search backfill (D-214) against the test emulators: items stored before D-214 (no
 * `nameWords`) get their word keys, and nothing else; a second run writes nothing.
 */
let env: RulesTestEnvironment;
const items = () => db().collection(`companies/${COMPANY_A}/items`);

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  connectAdmin({ mode: 'emulator', project: PROJECT_ID });
  await clearAuth();
  const actors = await createActors();
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
});

afterAll(async () => {
  await env.cleanup();
});

let printed: string[] = [];
const io = (): BackfillSearchIo => ({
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
  return runBackfillSearch(['--project', PROJECT_ID, '--company', COMPANY_A, ...extra], io());
};

describe('backfill-search (D-214)', () => {
  const blue = itemId('blue');
  const red = itemId('red');

  beforeEach(async () => {
    for (const ref of await items().listDocuments()) await ref.delete();
    await seedItems(env, COMPANY_A, [
      { id: blue, name: 'Blue ink' },
      { id: red, name: 'Red ink 700 ml' },
    ]);
    // Stored before D-214: no word keys.
    await asAdmin(env, (db) =>
      updateDoc(doc(db, `companies/${COMPANY_A}/items/${blue}`), { nameWords: deleteField() }),
    );
  });

  it('a dry run writes nothing; --apply writes only the missing keys; a second run none', async () => {
    const before = (await items().doc(blue).get()).data() ?? {};
    expect(await run()).toBe(0);
    expect(printed.at(-1)).toContain('2 items; would write 1; unchanged 1');
    expect((await items().doc(blue).get()).get('nameWords')).toBeUndefined();

    expect(await run('--apply')).toBe(0);
    expect(printed.at(-1)).toContain('2 items; wrote 1; unchanged 1');
    const after = (await items().doc(blue).get()).data() ?? {};
    expect(after['nameWords']).toEqual(nameWords('Blue ink'));
    // Nothing a person sees: not the update time, not the version.
    expect({ ...after, nameWords: undefined }).toEqual({ ...before, nameWords: undefined });

    expect(await run('--apply')).toBe(0);
    expect(printed.at(-1)).toContain('2 items; wrote 0; unchanged 2');
  });

  it('then a later word of the name finds the item', async () => {
    await run('--apply');
    const found = await items()
      .where('nameWords', 'array-contains', 'ink')
      .where('status', '==', 'active')
      .orderBy('nameLower')
      .get();
    expect(found.docs.map((d) => d.get('name') as string)).toEqual(['Blue ink', 'Red ink 700 ml']);
  });

  it('prints counts, never a name', async () => {
    await run('--apply');
    expect(printed.join('\n')).not.toMatch(/blue|red|ink/i);
  });
});
