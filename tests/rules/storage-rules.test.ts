import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { getBytes, listAll, ref, uploadString } from 'firebase/storage';
import { afterAll, beforeAll, describe, it } from 'vitest';

import { COMPANY_A, FORGED_CLAIMS } from '../support/actors';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Storage stays deny-all in Phase 1 (task 6); intent-based uploads arrive in Phase 3 (SECURITY
 * §6, D-023). Firestore rules are covered by firestore-rules.test.ts.
 */
let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

const actors: Array<[string, () => RulesTestContext]> = [
  ['a verified user', () => env.authenticatedContext('alice', { email_verified: true })],
  [
    'a user with forged claims',
    () => env.authenticatedContext('mallory', { email_verified: true, ...FORGED_CLAIMS }),
  ],
  ['anonymous', () => env.unauthenticatedContext()],
];

describe.each(actors)('Storage rules (deny-all): %s', (_label, makeContext) => {
  it('cannot upload, download, or list objects', async () => {
    const storage = makeContext().storage();
    const path = `companies/${COMPANY_A}/items/i1/photo.jpg`;
    await assertFails(uploadString(ref(storage, path), 'x'));
    await assertFails(getBytes(ref(storage, path)));
    await assertFails(listAll(ref(storage, `companies/${COMPANY_A}`)));
  });
});
