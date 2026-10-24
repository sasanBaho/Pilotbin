import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, setDoc, Timestamp } from 'firebase/firestore';
import {
  deleteObject,
  getBytes,
  getMetadata,
  listAll,
  ref,
  updateMetadata,
  uploadBytes,
  uploadString,
} from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { COMPANY_A, COMPANY_B, FORGED_CLAIMS } from '../support/actors';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Storage rules v1 (D-094): one bounded upload per server-made intent, into its staging folder;
 * members read their company's checked photos; everything else denied. The rules read the
 * membership and the intent from Firestore (cross-service), so both emulators run, and the
 * Firestore documents are seeded with the rules off.
 */
const RULES = readRepoFile('firebase/storage.rules');
let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: RULES },
  });
});

afterAll(async () => {
  await env.cleanup();
});

const MB2 = 2 * 1024 * 1024;
const INTENT = 'intentAAAAAAAAAAAAA1';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const staging = (file: string, cid = COMPANY_A, intent = INTENT) =>
  `staging/${cid}/${intent}/${file}`;
const photo = (file: string, cid = COMPANY_A) =>
  `companies/${cid}/items/${ITEM}/photos/${INTENT}/${file}`;
const JPEG = { contentType: 'image/jpeg' };
const bytes = (n: number) => new Uint8Array(n).fill(0x41);

async function seedIntent(fields: Record<string, unknown> = {}, cid = COMPANY_A, id = INTENT) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), `companies/${cid}/uploadIntents/${id}`), {
      kind: 'item_photo',
      itemId: ITEM,
      createdBy: 'bob',
      createdAt: Timestamp.now(),
      expiresAt: Timestamp.fromMillis(Date.now() + 10 * 60_000),
      maxBytes: MB2,
      contentType: 'image/jpeg',
      photoToken: '00000000-0000-4000-8000-000000000001',
      thumbToken: '00000000-0000-4000-8000-000000000002',
      used: false,
      ...fields,
    });
  });
}

beforeEach(async () => {
  await env.clearStorage();
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const member = (cid: string, uid: string, role: string, status = 'active') =>
      setDoc(doc(db, `companies/${cid}/members/${uid}`), { uid, role, status });
    await member(COMPANY_A, 'alice', 'manager');
    await member(COMPANY_A, 'bob', 'employee');
    await member(COMPANY_A, 'eve', 'manager', 'removed');
    await member(COMPANY_B, 'carol', 'manager');
    // Checked photos, and other company files, as the server stores them.
    for (const path of [
      photo('photo.jpg'),
      photo('thumb.jpg'),
      photo('photo.jpg', COMPANY_B),
      `companies/${COMPANY_A}/imports/job1/source.xlsx`,
      `companies/${COMPANY_A}/exports/job1/export.csv`,
      'root.txt',
    ]) {
      await uploadString(ref(ctx.storage(), path), 'seeded');
    }
  });
  await seedIntent();
});

const as = (uid: string, claims: Record<string, unknown> = {}) =>
  env.authenticatedContext(uid, { email_verified: true, ...claims });
const bob = () => as('bob');
const upload = (ctx: RulesTestContext, path: string, size = 1000, meta = JPEG) =>
  uploadBytes(ref(ctx.storage(), path), bytes(size), meta);

describe('Storage rules file', () => {
  it('allows exactly two things: create in staging, get of a checked photo', () => {
    const allows = RULES.split('\n').filter((line) => /^\s*allow\b/.test(line));
    expect(allows.map((line) => line.trim().split(':')[0])).toEqual(['allow create', 'allow get']);
  });
});

describe('uploading to an intent', () => {
  it('the member it was made for uploads its two files: photo.jpg and thumb.jpg', async () => {
    await assertSucceeds(upload(bob(), staging('photo.jpg')));
    await assertSucceeds(upload(bob(), staging('thumb.jpg')));
    // Exactly the limit is fine.
    await env.clearStorage();
    await assertSucceeds(upload(bob(), staging('photo.jpg'), MB2));
  });

  it.each([
    ['over the size limit', () => upload(bob(), staging('photo.jpg'), MB2 + 1)],
    ['not a JPEG', () => upload(bob(), staging('photo.jpg'), 1000, { contentType: 'image/png' })],
    [
      'without a content type',
      () => uploadBytes(ref(bob().storage(), staging('photo.jpg')), bytes(10)),
    ],
    ['under another name', () => upload(bob(), staging('photo.png'))],
    ['in a deeper folder', () => upload(bob(), staging('x/photo.jpg'))],
    [
      'to an intent that does not exist',
      () => upload(bob(), staging('photo.jpg', COMPANY_A, 'intentBBBBBBBBBBBBB2')),
    ],
    [
      'straight into the checked photos',
      () => upload(bob(), `companies/${COMPANY_A}/items/${ITEM}/photos/${INTENT}/new.jpg`),
    ],
    ['anywhere else', () => upload(bob(), `companies/${COMPANY_A}/imports/job2/source.xlsx`)],
  ])('refused: %s', async (_label, attempt) => {
    await assertFails(attempt());
  });

  it("another member can't use it, even a manager of the company", async () => {
    await assertFails(upload(as('alice'), staging('photo.jpg')));
  });

  it('refused once it is used or expired', async () => {
    await seedIntent({ used: true });
    await assertFails(upload(bob(), staging('photo.jpg')));
    await seedIntent({ expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    await assertFails(upload(bob(), staging('photo.jpg')));
  });

  it('refused for a member removed since the intent was made', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), `companies/${COMPANY_A}/members/bob`), {
        uid: 'bob',
        role: 'employee',
        status: 'removed',
      });
    });
    await assertFails(upload(bob(), staging('photo.jpg')));
  });

  it.each([
    ['a removed member (Eve)', () => as('eve')],
    ['a manager of another company (Carol)', () => as('carol')],
    ['someone with no membership (Dave)', () => as('dave')],
    ['an unverified user', () => env.authenticatedContext('bob', { email_verified: false })],
    ['Mallory with forged claims', () => as('mallory', FORGED_CLAIMS)],
    ['Anon', () => env.unauthenticatedContext()],
  ])('%s cannot upload, even to an intent made for them', async (_label, makeContext) => {
    const ctx = makeContext();
    const uid = (ctx as unknown as { authToken?: { sub?: string } }).authToken?.sub ?? 'anon';
    await seedIntent({ createdBy: uid });
    await assertFails(upload(ctx, staging('photo.jpg')));
  });

  it('an uploaded file cannot be changed, read, listed or deleted; only its uploader can replace it', async () => {
    await assertSucceeds(upload(bob(), staging('photo.jpg')));
    const object = ref(bob().storage(), staging('photo.jpg'));
    // Replacing it before the attach is allowed and harmless: attach checks what it reads.
    await assertSucceeds(uploadBytes(object, bytes(10), JPEG));
    await assertFails(
      uploadBytes(ref(as('alice').storage(), staging('photo.jpg')), bytes(10), JPEG),
    );
    await assertFails(updateMetadata(object, { customMetadata: { swapped: 'yes' } }));
    await assertFails(getBytes(object));
    await assertFails(getMetadata(object));
    await assertFails(listAll(ref(bob().storage(), `staging/${COMPANY_A}`)));
    await assertFails(deleteObject(object));
  });
});

describe('reading checked photos', () => {
  it('active members of the company read them; nobody writes or deletes them', async () => {
    for (const uid of ['alice', 'bob']) {
      const storage = as(uid).storage();
      await assertSucceeds(getBytes(ref(storage, photo('photo.jpg'))));
      await assertSucceeds(getMetadata(ref(storage, photo('thumb.jpg'))));
      await assertFails(uploadString(ref(storage, photo('photo.jpg')), 'overwrite'));
      await assertFails(deleteObject(ref(storage, photo('photo.jpg'))));
      await assertFails(listAll(ref(storage, `companies/${COMPANY_A}/items/${ITEM}/photos`)));
    }
  });

  it.each([
    ['a removed member (Eve)', () => as('eve')],
    ['a manager of another company (Carol)', () => as('carol')],
    ['someone with no membership (Dave)', () => as('dave')],
    ['an unverified member', () => env.authenticatedContext('alice', { email_verified: false })],
    ['Mallory with forged claims', () => as('mallory', FORGED_CLAIMS)],
    ['Anon', () => env.unauthenticatedContext()],
  ])('%s reads none of company A’s photos', async (_label, makeContext) => {
    const storage = makeContext().storage();
    await assertFails(getBytes(ref(storage, photo('photo.jpg'))));
    await assertFails(getMetadata(ref(storage, photo('thumb.jpg'))));
  });

  it("a member of A doesn't read B's photos", async () => {
    await assertFails(getBytes(ref(as('alice').storage(), photo('photo.jpg', COMPANY_B))));
    await assertSucceeds(getBytes(ref(as('carol').storage(), photo('photo.jpg', COMPANY_B))));
  });
});

describe('everything else stays denied', () => {
  it.each([
    `companies/${COMPANY_A}/imports/job1/source.xlsx`,
    `companies/${COMPANY_A}/exports/job1/export.csv`,
    'root.txt',
  ])('nobody reads, writes or deletes %s', async (path) => {
    for (const ctx of [as('alice'), bob(), env.unauthenticatedContext()]) {
      const object = ref(ctx.storage(), path);
      await assertFails(getBytes(object));
      await assertFails(uploadString(object, 'overwrite'));
      await assertFails(deleteObject(object));
    }
    await env.withSecurityRulesDisabled(async (ctx) => {
      expect(new TextDecoder().decode(await getBytes(ref(ctx.storage(), path)))).toBe('seeded');
    });
  });
});
