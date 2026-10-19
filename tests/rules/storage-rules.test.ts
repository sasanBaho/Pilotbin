import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteObject,
  getBytes,
  getMetadata,
  listAll,
  ref,
  updateMetadata,
  uploadString,
} from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { COMPANY_A, FORGED_CLAIMS } from '../support/actors';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Storage stays deny-all through Phase 1 (D-052); intent-based uploads arrive in Phase 3
 * (SECURITY §6, D-023). An object placed through the admin path proves the denials come from
 * the rules, not from a missing object.
 */
const RULES = readRepoFile('firebase/storage.rules');
let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    storage: { ...emulators.storage, rules: RULES },
  });
});

afterAll(async () => {
  await env.cleanup();
});

const PATHS = [
  `companies/${COMPANY_A}/items/i1/photo.jpg`,
  `companies/${COMPANY_A}/imports/job1/source.xlsx`,
  `companies/${COMPANY_A}/exports/job1/export.csv`,
  'users/alice/avatar.png',
  'root.txt',
];

beforeEach(async () => {
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const path of PATHS) await uploadString(ref(ctx.storage(), path), 'seeded');
  });
});

const actors: Array<[string, () => RulesTestContext]> = [
  // Alice is verified; whether she is a member does not matter to deny-all Storage rules.
  ['a verified member (Alice)', () => env.authenticatedContext('alice', { email_verified: true })],
  [
    'Mallory with forged claims',
    () => env.authenticatedContext('mallory', { email_verified: true, ...FORGED_CLAIMS }),
  ],
  ['Anon', () => env.unauthenticatedContext()],
];

describe('Storage rules file', () => {
  it('has exactly one rule, and it denies read and write', () => {
    const allows = RULES.split('\n').filter((line) => /^\s*allow\b/.test(line));
    expect(allows.map((line) => line.trim())).toEqual(['allow read, write: if false;']);
  });
});

describe.each(actors)('Storage (deny-all): %s', (_label, makeContext) => {
  it.each(PATHS)('cannot read, overwrite, change, or delete %s', async (path) => {
    const storage = makeContext().storage();
    const object = ref(storage, path);
    await assertFails(getBytes(object));
    await assertFails(getMetadata(object));
    await assertFails(uploadString(object, 'overwrite'));
    await assertFails(updateMetadata(object, { customMetadata: { tampered: 'yes' } }));
    await assertFails(deleteObject(object));
  });

  it('cannot create new objects or list anything', async () => {
    const storage = makeContext().storage();
    await assertFails(
      uploadString(ref(storage, `companies/${COMPANY_A}/items/new/photo.jpg`), 'x'),
    );
    await assertFails(listAll(ref(storage, `companies/${COMPANY_A}`)));
    await assertFails(listAll(ref(storage, '')));
  });

  it('leaves the seeded objects exactly as they were', async () => {
    const storage = makeContext().storage();
    for (const path of PATHS) {
      await assertFails(deleteObject(ref(storage, path)));
      await assertFails(uploadString(ref(storage, path), 'overwrite'));
    }
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (const path of PATHS) {
        const bytes = await getBytes(ref(ctx.storage(), path));
        expect(new TextDecoder().decode(bytes), path).toBe('seeded');
      }
    });
  });
});
