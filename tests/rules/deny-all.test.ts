import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
} from 'firebase/firestore';
import { getBytes, ref, uploadString } from 'firebase/storage';
import { afterAll, beforeAll, describe, it } from 'vitest';

import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

const actors: Array<[string, () => RulesTestContext]> = [
  ['signed-in user', () => env.authenticatedContext('alice', { email_verified: true })],
  [
    'user with forged platformAdmin claim',
    () => env.authenticatedContext('mallory', { platformAdmin: true }),
  ],
  ['anonymous', () => env.unauthenticatedContext()],
];

describe.each(actors)('Phase 0 deny-all rules: %s', (_label, makeContext) => {
  it('cannot read, list, write, or delete Firestore documents', async () => {
    const db = makeContext().firestore();
    await assertFails(getDoc(doc(db, 'companies/a')));
    await assertFails(getDocs(collection(db, 'companies')));
    await assertFails(getDocs(collectionGroup(db, 'items')));
    await assertFails(setDoc(doc(db, 'companies/a/items/i1'), { quantity: 1 }));
    await assertFails(setDoc(doc(db, 'users/alice'), { displayName: 'A' }));
    await assertFails(deleteDoc(doc(db, 'companies/a')));
  });

  it('cannot upload or download Storage objects', async () => {
    const storage = makeContext().storage();
    await assertFails(uploadString(ref(storage, 'companies/a/items/i1/photo.jpg'), 'x'));
    await assertFails(getBytes(ref(storage, 'companies/a/items/i1/photo.jpg')));
  });
});
