import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema, type ItemDoc } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { listAll, ref, type StorageReference } from 'firebase/storage';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { BASE_JPEG, GPS_JPEG } from '../../functions/src/features/photos/testdata/fixtures.testkit';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';
import { clearAllStorage } from '../support/storage';

/**
 * Item photos over the wire (D-094): the real callables, real uploads to the Storage emulator
 * under the real Storage rules, and the download URLs. Then the owner's races: two members
 * replacing or removing at the same moment end in one final state, with no orphaned files and
 * a consistent item.
 */
let env: RulesTestEnvironment;
let actors: Actors;

const A = `companies/${COMPANY_A}`;
const BUCKET = `${PROJECT_ID}.appspot.com`;
const STORAGE = `http://${emulators.storage.host}:${String(emulators.storage.port)}`;
const codeOf = (res: CallResult) => res.body.error?.message;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

let itemId = '';

beforeEach(async () => {
  await env.clearFirestore();
  await clearAllStorage(env);
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  const res = await call(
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
        quantity: 3,
        minQuantity: null,
        custom: {},
      },
    },
    actors.alice.idToken,
  );
  expect(res.status).toBe(200);
  itemId = (res.body.result as { id: string }).id;
});

async function item(): Promise<ItemDoc> {
  let data: unknown;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `${A}/items/${itemId}`))).data();
  });
  return itemDocSchema.parse(data);
}

async function auditActions(): Promise<string[]> {
  let actions: string[] = [];
  await asAdmin(env, async (db) => {
    actions = (await getDocs(collection(db, `${A}/auditLog`))).docs
      .map((d) => d.get('action') as string)
      .filter((a) => a.startsWith('item.photo_'))
      .sort();
  });
  return actions;
}

/** Every object under a prefix, listed with the rules off. */
async function objectsUnder(prefix: string): Promise<string[]> {
  let paths: string[] = [];
  await env.withSecurityRulesDisabled(async (ctx) => {
    const walk = async (at: StorageReference): Promise<string[]> => {
      const page = await listAll(at);
      const nested = await Promise.all(page.prefixes.map(walk));
      return [...page.items.map((i) => i.fullPath), ...nested.flat()];
    };
    paths = (await walk(ref(ctx.storage(`gs://${BUCKET}`), prefix))).sort();
  });
  return paths;
}
const photoObjects = () => objectsUnder(`${A}/items/${itemId}/photos`);
const stagingObjects = () => objectsUnder(`staging/${COMPANY_A}`);

/** An upload as the browser makes it: Storage's REST API with the user's ID token. */
async function put(user: TestUser, path: string, bytes: Uint8Array, contentType = 'image/jpeg') {
  const res = await fetch(`${STORAGE}/v0/b/${BUCKET}/o?name=${encodeURIComponent(path)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${user.idToken}`, 'Content-Type': contentType },
    body: Buffer.from(bytes),
  });
  return res.status;
}

interface Intent {
  intentId: string;
  photoPath: string;
  thumbPath: string;
}
async function startUpload(user: TestUser): Promise<Intent> {
  const res = await call(
    'createUploadIntent',
    { companyId: COMPANY_A, itemId, kind: 'item_photo', requestId: crypto.randomUUID() },
    user.idToken,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as Intent;
}
/** Starts an upload and sends both files. */
async function staged(user: TestUser, photo = BASE_JPEG, thumb = BASE_JPEG): Promise<Intent> {
  const intent = await startUpload(user);
  expect(await put(user, intent.photoPath, photo)).toBe(200);
  expect(await put(user, intent.thumbPath, thumb)).toBe(200);
  return intent;
}
const attach = (user: TestUser, intentId: string) =>
  call(
    'attachItemPhoto',
    { companyId: COMPANY_A, intentId, requestId: crypto.randomUUID() },
    user.idToken,
  );
const remove = (user: TestUser) =>
  call(
    'removeItemPhoto',
    { companyId: COMPANY_A, itemId, requestId: crypto.randomUUID() },
    user.idToken,
  );
const fetchStatus = async (url: string) => (await fetch(url)).status;
/** A deleted file's URL no longer serves it (the emulator answers 403, not 404). */
const gone = async (url: string | undefined) => {
  expect([403, 404]).toContain(await fetchStatus(url ?? ''));
};

/** The item and Storage agree: no photo and no files, or the photo's two files and no others. */
async function expectConsistent() {
  const current = await item();
  const files = await photoObjects();
  if (current.photo === undefined) {
    expect(files).toEqual([]);
  } else {
    const folder = `${A}/items/${itemId}/photos/${current.photo.intentId}`;
    expect(files, current.photo.url).toEqual([`${folder}/photo.jpg`, `${folder}/thumb.jpg`]);
    expect(await fetchStatus(current.photo.url)).toBe(200);
    expect(await fetchStatus(current.photo.thumbUrl)).toBe(200);
  }
  expect(await stagingObjects()).toEqual([]);
  return current;
}

describe('adding, replacing and removing a photo', () => {
  it('an employee adds one: stored stripped, served by its URL, staging emptied, version kept', async () => {
    const before = await item();
    const intent = await staged(actors.bob, GPS_JPEG);
    const res = await attach(actors.bob, intent.intentId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.result).toMatchObject({
      applied: true,
      replaced: false,
      photo: { width: 64, height: 48 },
    });

    const after = await expectConsistent();
    expect(after.photo).toMatchObject({ intentId: intent.intentId, uploadedBy: actors.bob.uid });
    expect(after.version).toBe(before.version);
    expect(after.updatedAt.toMillis()).toBeGreaterThan(before.updatedAt.toMillis());
    // What the URL serves has no Exif and no GPS: the server's stripped copy.
    const served = new Uint8Array(await (await fetch(after.photo?.url ?? '')).arrayBuffer());
    expect(Buffer.from(served).toString('latin1')).not.toContain('Exif');
    expect(served.length).toBeLessThan(GPS_JPEG.length);
    expect(await auditActions()).toEqual(['item.photo_added']);
  });

  it('a manager replaces it: the old files and their URLs are gone, new tokens', async () => {
    await attach(actors.bob, (await staged(actors.bob)).intentId);
    const old = (await item()).photo;
    const res = await attach(actors.alice, (await staged(actors.alice)).intentId);
    expect(res.body.result).toMatchObject({ applied: true, replaced: true });
    const now = await expectConsistent();
    expect(now.photo?.url).not.toBe(old?.url);
    await gone(old?.url);
    await gone(old?.thumbUrl);
    expect(await auditActions()).toEqual(['item.photo_added', 'item.photo_replaced']);
  });

  it('an employee removes it: both files deleted, the URLs stop working', async () => {
    await attach(actors.alice, (await staged(actors.alice)).intentId);
    const old = (await item()).photo;
    const res = await remove(actors.bob);
    expect(res.body.result).toEqual({ removed: true });
    await expectConsistent();
    expect((await item()).photo).toBeUndefined();
    await gone(old?.url);
    await gone(old?.thumbUrl);
    expect(await auditActions()).toEqual(['item.photo_added', 'item.photo_removed']);
  });
});

describe('refusals', () => {
  it('a file that is not a JPEG, uploaded as one, is PHOTO_INVALID; nothing is kept', async () => {
    const intent = await staged(
      actors.bob,
      new TextEncoder().encode('<html><script></script></html>'),
    );
    expect(codeOf(await attach(actors.bob, intent.intentId))).toBe('PHOTO_INVALID');
    await expectConsistent();
    expect((await item()).photo).toBeUndefined();
  });

  it("Storage refuses: someone else's intent, over 2 MB, not image/jpeg", async () => {
    const intent = await startUpload(actors.bob);
    expect(await put(actors.alice, intent.photoPath, BASE_JPEG)).toBe(403);
    expect(await put(actors.bob, intent.photoPath, new Uint8Array(2 * 1024 * 1024 + 1))).toBe(403);
    expect(await put(actors.bob, intent.photoPath, BASE_JPEG, 'image/png')).toBe(403);
    expect(await stagingObjects()).toEqual([]);
  });

  it("someone else's upload can't be attached; an attached intent can't be uploaded to again", async () => {
    const intent = await staged(actors.bob);
    expect(codeOf(await attach(actors.alice, intent.intentId))).toBe('ENTRY_NOT_FOUND');
    expect((await attach(actors.bob, intent.intentId)).status).toBe(200);
    expect(await put(actors.bob, intent.photoPath, BASE_JPEG)).toBe(403);
  });
});

describe('races (owner, D-094): one final state, no orphaned files, a consistent item', () => {
  it(
    'two members replace at the same moment: both commit, the later wins, the earlier is cleaned up',
    async () => {
      await attach(actors.alice, (await staged(actors.alice)).intentId);
      for (let round = 0; round < 3; round += 1) {
        const [one, two] = await Promise.all([staged(actors.alice), staged(actors.bob)]);
        const results = await Promise.all([
          attach(actors.alice, one.intentId),
          attach(actors.bob, two.intentId),
        ]);
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        const final = await expectConsistent();
        expect([one.intentId, two.intentId]).toContain(final.photo?.intentId);
      }
      expect(await auditActions()).toEqual([
        'item.photo_added',
        ...Array.from({ length: 6 }, () => 'item.photo_replaced'),
      ]);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'two members remove at the same moment: one removes, the other finds nothing',
    async () => {
      await attach(actors.alice, (await staged(actors.alice)).intentId);
      const results = await Promise.all([remove(actors.alice), remove(actors.bob)]);
      expect(results.map((r) => (r.body.result as { removed: boolean }).removed).sort()).toEqual([
        false,
        true,
      ]);
      await expectConsistent();
      expect(await auditActions()).toEqual(['item.photo_added', 'item.photo_removed']);
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'one member replaces while another removes: either order leaves the item and Storage agreeing',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        await attach(actors.alice, (await staged(actors.alice)).intentId);
        const next = await staged(actors.bob);
        const results = await Promise.all([
          attach(actors.bob, next.intentId),
          remove(actors.alice),
        ]);
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        const final = await expectConsistent();
        if (final.photo !== undefined) expect(final.photo.intentId).toBe(next.intentId);
      }
    },
    RACE_TIMEOUT_MS,
  );

  it(
    'a double tap: the same upload attached twice at once is applied once',
    async () => {
      const intent = await staged(actors.bob);
      const results = await Promise.all([
        attach(actors.bob, intent.intentId),
        attach(actors.bob, intent.intentId),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results.map((r) => (r.body.result as { applied: boolean }).applied).sort()).toEqual([
        false,
        true,
      ]);
      await expectConsistent();
      expect(await auditActions()).toEqual(['item.photo_added']);
    },
    RACE_TIMEOUT_MS,
  );
});
