import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aborted, type FakeStore } from '../../../core/fake-firestore.testkit';

/** Item photos (D-094) against the in-memory Firestore and in-memory files. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import {
  fixedClock,
  itemPhotoPath,
  stagingPhotoPath,
  UPLOAD_ATTACH_WINDOW_MS,
  type Clock,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { writeAudit } from '../../../core/audit';
import type { PhotoFiles } from '../repo/photo-files';
import { BASE_JPEG, GPS_JPEG, withSize } from '../testdata/fixtures.testkit';
import { checkJpeg } from './jpeg';
import {
  attachItemPhoto,
  createUploadIntent,
  removeItemPhoto,
  uploadIntentIdFor,
  type PhotoDeps,
} from './photos';

const CID = '0123456789abcdef0123456789abcdef';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const NOW = new Date('2026-10-24T12:00:00Z');
const base = `companies/${CID}`;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = (uid: string, role: 'manager' | 'employee') =>
  ({
    companyId: CID,
    uid,
    role,
    capability: 'manage_item_photos',
    displayName: uid === 'bob' ? 'Bob Employee' : 'Alice Manager',
  }) as unknown as CompanyContext;
const alice = context('alice', 'manager');
const bob = context('bob', 'employee');

/** Files in memory; `failSave` breaks writes to make the failure paths testable. */
const files = new Map<string, { bytes: Uint8Array; token: string }>();
const fakeFiles: PhotoFiles = {
  read: (path) => Promise.resolve(files.get(path)?.bytes ?? null),
  save: (path, bytes, token) => {
    files.set(path, { bytes, token });
    return Promise.resolve();
  },
  remove: (paths) => {
    for (const path of paths) files.delete(path);
    return Promise.resolve();
  },
  url: (path, token) =>
    `https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/${encodeURIComponent(path)}?alt=media&token=${token}`,
};
let tokens = 0;
const deps = (clock: Clock = fixedClock(NOW)): PhotoDeps => ({
  clock,
  files: fakeFiles,
  newToken: () => `00000000-0000-4000-8000-${String((tokens += 1)).padStart(12, '0')}`,
  writeAudit,
});
let requests = 0;
const nextReq = () => `10000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;

function seed({
  status = 'active',
  photoLimit = 60,
}: { status?: string; photoLimit?: number | null } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  files.clear();
  for (const [uid, role] of [
    ['alice', 'manager'],
    ['bob', 'employee'],
  ] as const) {
    store.docs.set(`${base}/members/${uid}`, { uid, role, status: 'active', displayName: uid });
  }
  // The company itself (D-120: the access check reads its status).
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(NOW.getTime() + 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  const rateLimits: Record<string, number> = {
    writesPerMinutePerUser: 60,
    companyCreationsPerHourPerUser: 5,
    invitesPerDayPerCompany: 20,
  };
  if (photoLimit !== null) rateLimits['photoUploadsPerHourPerUser'] = photoLimit;
  store.docs.set('platformConfig/global', {
    trialDays: 30,
    repeatTrialDays: 0,
    maxCompaniesPerUser: 5,
    rateLimits,
    inviteExpiryDays: 7,
    recentSignInMinutes: 5,
    trialBannerDays: 7,
    defaultUnits: [{ label: 'each', precision: 0 }],
    defaultTimezone: 'America/Toronto',
    updatedAt: ts(0),
    updatedBy: 'test',
  });
  store.docs.set(`${base}/items/${ITEM}`, {
    name: 'Tiramisu',
    nameLower: 'tiramisu',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision: 0,
    quantity: 4,
    minQuantity: null,
    lowStock: false,
    status,
    procurement: { state: 'none' },
    createdAt: ts(0),
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    updatedAt: ts(0),
    updatedBy: 'alice',
    version: 7,
  });
}

const item = () => store.docs.get(`${base}/items/${ITEM}`) as Record<string, unknown>;
const audit = () =>
  [...store.docs.entries()]
    .filter(([path]) => path.startsWith(`${base}/auditLog/`))
    .map(([, data]) => data);
const filesUnder = (prefix: string) => [...files.keys()].filter((p) => p.startsWith(prefix)).sort();
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof AppError ? error.code : String(error);
  }
  return 'resolved';
};

/** Creates an intent and "uploads" its two files, as the browser would. */
async function upload(
  who = alice,
  photo: Uint8Array = BASE_JPEG,
  thumb: Uint8Array | null = BASE_JPEG,
) {
  const intent = await createUploadIntent(
    who,
    { companyId: CID, itemId: ITEM, kind: 'item_photo', requestId: nextReq() },
    deps(),
  );
  files.set(intent.photoPath, { bytes: photo, token: '' });
  if (thumb !== null) files.set(intent.thumbPath, { bytes: thumb, token: '' });
  return intent;
}
const attach = (intentId: string, who = alice, d = deps()) =>
  attachItemPhoto(who, { companyId: CID, intentId, requestId: nextReq() }, d);

beforeEach(() => {
  seed();
});

describe('createUploadIntent', () => {
  it('records one bounded upload for the caller, with the tokens its files will get', async () => {
    const requestId = nextReq();
    const result = await createUploadIntent(
      bob,
      { companyId: CID, itemId: ITEM, kind: 'item_photo', requestId },
      deps(),
    );
    const id = uploadIntentIdFor(bob, requestId);
    expect(result).toEqual({
      intentId: id,
      photoPath: stagingPhotoPath(CID, id, 'photo.jpg'),
      thumbPath: stagingPhotoPath(CID, id, 'thumb.jpg'),
      maxBytes: 2 * 1024 * 1024,
      contentType: 'image/jpeg',
      expiresAt: NOW.getTime() + 10 * 60_000,
    });
    expect(store.docs.get(`${base}/uploadIntents/${id}`)).toMatchObject({
      kind: 'item_photo',
      itemId: ITEM,
      createdBy: 'bob',
      used: false,
      photoToken: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
    });
  });

  it('the same requestId again returns the same intent and counts once', async () => {
    const input = {
      companyId: CID,
      itemId: ITEM,
      kind: 'item_photo' as const,
      requestId: nextReq(),
    };
    const first = await createUploadIntent(alice, input, deps());
    expect(await createUploadIntent(alice, input, deps())).toEqual(first);
    const counters = [...store.docs.entries()].filter(([p]) => p.startsWith('rateLimits/'));
    expect(counters.map(([, d]) => d['count'])).toEqual([1]);
  });

  it('per-user limit: at the limit, RATE_LIMITED and nothing written', async () => {
    seed({ photoLimit: 1 });
    await upload(bob);
    const before = store.docs.size;
    expect(await code(upload(bob))).toBe('RATE_LIMITED');
    expect(store.docs.size).toBe(before);
    // Another user has their own budget.
    await upload(alice);
  });

  it('fails closed (INTERNAL) while the config has no photo limit', async () => {
    seed({ photoLimit: null });
    expect(await code(upload())).toBe('INTERNAL');
  });

  it('an archived item is ITEM_ARCHIVED; a missing one ENTRY_NOT_FOUND', async () => {
    seed({ status: 'archived' });
    expect(await code(upload())).toBe('ITEM_ARCHIVED');
    store.docs.delete(`${base}/items/${ITEM}`);
    expect(await code(upload())).toBe('ENTRY_NOT_FOUND');
  });
});

describe('attachItemPhoto', () => {
  it('an employee adds a photo: checked, stripped files with the intent tokens; the item and audit', async () => {
    const intent = await upload(bob, GPS_JPEG);
    const result = await attach(intent.intentId, bob);
    const stored = store.docs.get(`${base}/uploadIntents/${intent.intentId}`) as Record<
      string,
      string
    >;
    const photoPath = itemPhotoPath(CID, ITEM, intent.intentId, 'photo.jpg');
    const thumbPath = itemPhotoPath(CID, ITEM, intent.intentId, 'thumb.jpg');

    expect(filesUnder(`${base}/items/`)).toEqual([photoPath, thumbPath].sort());
    expect(files.get(photoPath)?.token).toBe(stored['photoToken']);
    expect(files.get(thumbPath)?.token).toBe(stored['thumbToken']);
    // The stored file is the stripped one: no GPS data reaches Storage.
    const strippedGps = checkJpeg(GPS_JPEG, { maxBytes: 3e6, maxSide: 1600 });
    expect(strippedGps.ok && files.get(photoPath)?.bytes).toEqual(
      strippedGps.ok && strippedGps.bytes,
    );
    expect(Buffer.from(files.get(photoPath)?.bytes ?? []).toString('latin1')).not.toContain('Exif');
    // The staged originals are gone.
    expect(filesUnder(`staging/${CID}/`)).toEqual([]);

    expect(result).toEqual({
      applied: true,
      replaced: false,
      photo: {
        url: fakeFiles.url(photoPath, stored['photoToken'] ?? ''),
        thumbUrl: fakeFiles.url(thumbPath, stored['thumbToken'] ?? ''),
        width: 64,
        height: 48,
      },
    });
    expect(item()).toMatchObject({
      photo: { intentId: intent.intentId, width: 64, height: 48, uploadedBy: 'bob' },
      updatedBy: 'bob',
      version: 7,
    });
    expect((item()['updatedAt'] as Timestamp).toMillis()).toBe(NOW.getTime());
    expect(stored['used']).toBe(true);
    const entries = audit();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      action: 'item.photo_added',
      actorUid: 'bob',
      targetType: 'item',
      targetId: ITEM,
      metadata: { name: 'Tiramisu' },
    });
    // No file name, path, URL or token in the audit entry.
    expect(JSON.stringify(entries[0])).not.toMatch(/jpg|https?:|token|staging|photos\//);
  });

  it('a retry of the same intent changes nothing and reports the photo', async () => {
    const intent = await upload();
    const first = await attach(intent.intentId);
    expect(await attach(intent.intentId)).toEqual({ ...first, applied: false });
    expect(audit()).toHaveLength(1);
  });

  it('replacing: the old files are deleted, the new ones have new tokens, version unchanged', async () => {
    const one = await upload();
    await attach(one.intentId);
    const oldUrl = (item()['photo'] as { url: string }).url;
    const two = await upload(bob);
    const result = await attach(two.intentId, bob);
    expect(result).toMatchObject({ applied: true, replaced: true });
    expect(filesUnder(`${base}/items/`)).toEqual(
      [
        itemPhotoPath(CID, ITEM, two.intentId, 'photo.jpg'),
        itemPhotoPath(CID, ITEM, two.intentId, 'thumb.jpg'),
      ].sort(),
    );
    expect((item()['photo'] as { url: string }).url).not.toBe(oldUrl);
    expect(item()['version']).toBe(7);
    expect(
      audit()
        .map((e) => e['action'])
        .sort(),
    ).toEqual(['item.photo_added', 'item.photo_replaced']);
  });

  it("someone else's upload is ENTRY_NOT_FOUND, and nothing changes", async () => {
    const intent = await upload(alice);
    expect(await code(attach(intent.intentId, bob))).toBe('ENTRY_NOT_FOUND');
    expect(item()['photo']).toBeUndefined();
  });

  it.each([
    ['a file that is not a JPEG', new TextEncoder().encode('<html></html>'), BASE_JPEG],
    ['a photo over 1600 px', withSize(BASE_JPEG, 2000, 1000), BASE_JPEG],
    ['a thumbnail over 320 px', BASE_JPEG, withSize(BASE_JPEG, 400, 300)],
    ['no thumbnail', BASE_JPEG, null],
  ])(
    '%s is PHOTO_INVALID: the staged files are deleted, nothing stored, the item unchanged',
    async (_label, photo, thumb) => {
      const intent = await upload(alice, photo, thumb);
      expect(await code(attach(intent.intentId))).toBe('PHOTO_INVALID');
      expect([...files.keys()]).toEqual([]);
      expect(item()['photo']).toBeUndefined();
      expect(audit()).toEqual([]);
    },
  );

  it('after the attach window, UPLOAD_EXPIRED', async () => {
    const intent = await upload();
    const later = fixedClock(new Date(NOW.getTime() + UPLOAD_ATTACH_WINDOW_MS + 1));
    expect(await code(attach(intent.intentId, alice, deps(later)))).toBe('UPLOAD_EXPIRED');
    expect(filesUnder(`staging/${CID}/`)).toEqual([]);
  });

  it('an item archived after the upload: ITEM_ARCHIVED, and the files the attach stored are deleted', async () => {
    const intent = await upload();
    store.docs.set(`${base}/items/${ITEM}`, { ...item(), status: 'archived' });
    expect(await code(attach(intent.intentId))).toBe('ITEM_ARCHIVED');
    expect([...files.keys()]).toEqual([]);
  });

  it('a used intent whose photo was replaced since: UPLOAD_EXPIRED', async () => {
    const one = await upload();
    await attach(one.intentId);
    await attach((await upload()).intentId);
    expect(await code(attach(one.intentId))).toBe('UPLOAD_EXPIRED');
  });
});

/** What a parallel attach of `intentId` leaves behind once it has committed. */
function committedElsewhere(intentId: string, who = 'alice') {
  const token = '00000000-0000-4000-8000-0000000000ff';
  const photoPath = itemPhotoPath(CID, ITEM, intentId, 'photo.jpg');
  const thumbPath = itemPhotoPath(CID, ITEM, intentId, 'thumb.jpg');
  files.set(photoPath, { bytes: BASE_JPEG, token });
  files.set(thumbPath, { bytes: BASE_JPEG, token });
  store.docs.set(`${base}/items/${ITEM}`, {
    ...item(),
    photo: {
      intentId,
      url: fakeFiles.url(photoPath, token),
      thumbUrl: fakeFiles.url(thumbPath, token),
      width: 64,
      height: 48,
      sizeBytes: BASE_JPEG.length,
      thumbSizeBytes: BASE_JPEG.length,
      uploadedBy: who,
      uploadedAt: ts(NOW.getTime()),
    },
  });
  return [photoPath, thumbPath];
}

/**
 * The interleavings the emulator can't produce on demand (one user's calls are serialized by
 * the per-user rate-limit counter, and a remove's short transaction usually wins): staged
 * here with the commit hook, which lets "another" transaction commit and forces a retry.
 */
describe('interleavings, staged exactly', () => {
  it('a parallel retry of the same upload commits first: this attach reports it and writes nothing', async () => {
    const intent = await upload();
    let paths: string[] = [];
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      paths = committedElsewhere(intent.intentId);
      const ref = `${base}/uploadIntents/${intent.intentId}`;
      store.docs.set(ref, { ...store.docs.get(ref), used: true });
      throw aborted();
    };
    const result = await attach(intent.intentId);
    expect(result).toMatchObject({ applied: false, replaced: false });
    expect(audit()).toEqual([]);
    for (const path of paths) expect(files.has(path), path).toBe(true);
  });

  it('a replace commits while a remove runs: the remove deletes what it removed, read in its transaction', async () => {
    const first = await upload();
    await attach(first.intentId);
    const newer = 'newerAAAAAAAAAAAAAA1';
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      // The replace commits, then deletes the files it replaced.
      committedElsewhere(newer, 'bob');
      for (const file of ['photo.jpg', 'thumb.jpg'] as const) {
        files.delete(itemPhotoPath(CID, ITEM, first.intentId, file));
      }
      throw aborted();
    };
    expect(
      await removeItemPhoto(bob, { companyId: CID, itemId: ITEM, requestId: nextReq() }, deps()),
    ).toEqual({ removed: true });
    expect(item()['photo']).toBeUndefined();
    expect([...files.keys()]).toEqual([]);
  });

  it('a failed attach keeps the files when a parallel retry of the same upload made them the photo', async () => {
    const intent = await upload();
    let paths: string[] = [];
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      paths = committedElsewhere(intent.intentId);
      // …and then this attach fails: its caller was removed meanwhile.
      store.docs.set(`${base}/members/alice`, {
        ...store.docs.get(`${base}/members/alice`),
        status: 'removed',
      });
      throw aborted();
    };
    expect(await code(attach(intent.intentId))).toBe('PERMISSION_DENIED');
    for (const path of paths) expect(files.has(path), path).toBe(true);
    expect((item()['photo'] as { intentId: string }).intentId).toBe(intent.intentId);
  });
});

describe('removeItemPhoto', () => {
  it('an employee removes the photo: both files deleted, one audit entry, version unchanged', async () => {
    await attach((await upload()).intentId);
    const result = await removeItemPhoto(
      bob,
      { companyId: CID, itemId: ITEM, requestId: nextReq() },
      deps(),
    );
    expect(result).toEqual({ removed: true });
    expect([...files.keys()]).toEqual([]);
    expect(item()['photo']).toBeUndefined();
    expect(item()).toMatchObject({ updatedBy: 'bob', version: 7 });
    expect(
      audit()
        .map((e) => e['action'])
        .sort(),
    ).toEqual(['item.photo_added', 'item.photo_removed']);
    // Again: nothing to remove, nothing written.
    expect(
      await removeItemPhoto(bob, { companyId: CID, itemId: ITEM, requestId: nextReq() }, deps()),
    ).toEqual({ removed: false });
    expect(audit()).toHaveLength(2);
  });

  it('on an archived item: ITEM_ARCHIVED, and the files stay', async () => {
    await attach((await upload()).intentId);
    store.docs.set(`${base}/items/${ITEM}`, { ...item(), status: 'archived' });
    expect(
      await code(
        removeItemPhoto(alice, { companyId: CID, itemId: ITEM, requestId: nextReq() }, deps()),
      ),
    ).toBe('ITEM_ARCHIVED');
    expect(filesUnder(`${base}/items/`)).toHaveLength(2);
  });
});
