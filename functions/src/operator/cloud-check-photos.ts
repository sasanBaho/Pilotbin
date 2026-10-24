#!/usr/bin/env node
// Cloud check for item photos (D-094): CLOUD_DEV_RUNBOOK §15, automated.
//
//   node scripts/operator/dist/cloud-check-photos.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates three throwaway accounts (a manager, an employee
// who joins by invite, and an outsider with a company of their own), one company with a few
// items, and proves on the real services:
// - App Check refuses a signed-in upload and a signed-in direct read that carry no App Check
//   token, each next to the same request with one (the control) succeeding;
// - what a tokened download URL is served without (SECURITY §6.4 says: sign-in and App Check);
// - the whole add, replace and remove flow for a manager and for an employee;
// - refusals for an outsider, forged tokens, an expired intent and a used intent;
// - two members replacing at once end in one photo with exactly its two files;
// - archived items refuse photo changes.
// It deletes everything it made, the Storage files included, even when a check fails.
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID, NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET:
//   the public web config, as in apps/web/.env.cloud.local (source that file).
// - The password for the throwaway accounts, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line per check, and nothing else.
// Details come only from scripts/lib/check-detail.mjs. Exit 0 only when every check passed.
import { randomUUID } from 'node:crypto';

import {
  companyStoragePrefixes,
  FUNCTIONS_REGION,
  itemDocSchema,
  itemPhotoPath,
  itemPhotosFolder,
  stagingPhotoPath,
  type CompanyId,
  type ItemDoc,
} from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from '../../../scripts/lib/check-detail.mjs';
import { jobCompanyCollection, jobCompanyDoc } from '../core/repo';
import {
  askPassword,
  CHECK_PROJECT,
  guard,
  postJson,
  say,
  type Response,
} from './cloud-check-common';
import { forgedTokens } from './firestore-rest';
import { Refusal } from './guards';
import { BASE_JPEG_BASE64, GPS_JPEG_BASE64 } from './photo-fixtures';
import {
  appCheckVerdict,
  folderMatches,
  hasExif,
  isGone,
  isRefused,
  raceVerdict,
  TOKEN_URL_DOCUMENTED_STATUS,
} from './photo-check-rules';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const STORAGE = 'https://firebasestorage.googleapis.com/v0/b';
const BUCKET_PATTERN = /^pilotbin-dev\.(firebasestorage\.app|appspot\.com)$/;
const PHOTO = new Uint8Array(Buffer.from(GPS_JPEG_BASE64, 'base64'));
const THUMB = new Uint8Array(Buffer.from(BASE_JPEG_BASE64, 'base64'));

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, three accounts, two companies, an employee by invite, items',
  uploadAppCheck:
    'App Check refuses a signed-in upload without its token; the same upload with it succeeds',
  readAppCheck:
    'App Check refuses a signed-in direct read without its token; the same read with it succeeds',
  tokenUrl: 'a tokened download URL is served without sign-in or App Check, as SECURITY §6.4 says',
  manager:
    'a manager adds, replaces and removes a photo: GPS stripped, old URLs gone, files match, audited',
  employee: 'an employee adds, replaces and removes a photo, the same way',
  refusals:
    'refused: an outsider, forged tokens, an upload to an expired intent; a used intent attaches nothing new',
  race: 'two members replacing at once: one final photo, exactly its two files, no staging left',
  archived: 'an archived item refuses a new upload, an attach and a remove',
} as const;

interface User {
  email: string;
  uid?: string;
  idToken?: string;
}

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';

async function main(): Promise<void> {
  // Checked first, so a wrong bucket is refused before anything else (and testable without a
  // terminal).
  const bucketName = process.env['NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET'] ?? '';
  if (!BUCKET_PATTERN.test(bucketName)) {
    throw new Refusal(
      'Refusing: NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET must be the pilotbin-dev default bucket.',
    );
  }
  const cfg = guard(
    'cloud-check-photos',
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  const password = await askPassword('Password for the three throwaway accounts');

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth();
  const db = getFirestore();
  const bucket = getStorage().bucket(bucketName);
  const runId = randomUUID().slice(0, 8);
  const users: Record<'manager' | 'employee' | 'outsider', User> = {
    manager: { email: `cloud-check-${runId}-photos-manager@example.com` },
    employee: { email: `cloud-check-${runId}-photos-employee@example.com` },
    outsider: { email: `cloud-check-${runId}-photos-outsider@example.com` },
  };
  const companies: { a?: CompanyId; b?: CompanyId } = {};
  const items: Record<string, string> = {};
  let appCheck = '';
  const outcomes: boolean[] = [];

  const report = (name: string, ok: boolean, detail: string) => {
    outcomes.push(ok);
    say(ok ? `PASS ${name}` : failLine(name, detail));
  };
  const check = async (name: string, run: () => Promise<true | string>): Promise<boolean> => {
    let result: true | string;
    step = stepOf(Object.keys(CHECKS).find((key) => CHECKS[key as keyof typeof CHECKS] === name));
    try {
      result = await run();
    } catch (error) {
      result = exceptionDetail(step, error);
    }
    report(name, result === true, typeof result === 'string' ? result : '');
    return result === true;
  };
  const notRun = fixedDetail('not-run');

  const call = (name: string, user: User | string, data: unknown) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      {
        Authorization: `Bearer ${typeof user === 'string' ? user : (user.idToken ?? '')}`,
        'X-Firebase-AppCheck': appCheck,
      },
    );
  const cid = () => companies.a as CompanyId;
  const storageHeaders = (token: string, withAppCheck: boolean): Record<string, string> => ({
    Authorization: `Firebase ${token}`,
    ...(withAppCheck ? { 'X-Firebase-AppCheck': appCheck } : {}),
  });
  /** An upload as the web app makes it (Storage REST), with or without App Check. */
  const upload = async (token: string, path: string, bytes: Uint8Array, withAppCheck = true) =>
    (
      await fetch(`${STORAGE}/${bucketName}/o?name=${encodeURIComponent(path)}`, {
        method: 'POST',
        headers: { ...storageHeaders(token, withAppCheck), 'Content-Type': 'image/jpeg' },
        body: Buffer.from(bytes),
      })
    ).status;
  /** A direct signed-in read (no download token): the Storage rules and App Check decide. */
  const directRead = async (token: string, path: string, withAppCheck: boolean) =>
    (
      await fetch(`${STORAGE}/${bucketName}/o/${encodeURIComponent(path)}?alt=media`, {
        headers: storageHeaders(token, withAppCheck),
      })
    ).status;
  /** A tokened download URL, as anyone holding it would fetch it: no headers at all. */
  const bare = async (url: string) => {
    const res = await fetch(url);
    return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
  };
  const item = async (id: string): Promise<ItemDoc> =>
    itemDocSchema.parse((await jobCompanyCollection(cid(), 'items').doc(id).get()).data());
  /** The item's photo folder, as `{intentId}/{file}` paths. */
  const photoFolder = async (id: string) => {
    const prefix = itemPhotosFolder(cid(), id);
    const [files] = await bucket.getFiles({ prefix });
    return files.map((f) => f.name.slice(prefix.length));
  };
  const stagingOf = async (intentIds: readonly string[]) =>
    (
      await Promise.all(
        intentIds.map(
          async (id) =>
            (await bucket.getFiles({ prefix: `${companyStoragePrefixes(cid())[1]}${id}/` }))[0],
        ),
      )
    )
      .flat()
      .map((f) => f.name);
  const photoAudits = async (id: string) =>
    (await jobCompanyCollection(cid(), 'auditLog').where('targetId', '==', id).get()).docs
      .map((d) => d.get('action') as string)
      .filter((a) => a.startsWith('item.photo_'))
      .sort();

  interface Intent {
    intentId: string;
    photoPath: string;
    thumbPath: string;
  }
  const startUpload = async (user: User, itemId: string): Promise<Intent | string> => {
    const res = await call('createUploadIntent', user, {
      companyId: cid(),
      itemId,
      kind: 'item_photo',
      requestId: randomUUID(),
    });
    if (res.status !== 200) return responseDetail(res);
    const result = res.body.result as Partial<Intent> | undefined;
    if (typeof result?.intentId !== 'string') return fixedDetail('unexpected-result');
    return result as Intent;
  };
  /** An intent with both files uploaded (with App Check), ready to attach. */
  const staged = async (user: User, itemId: string): Promise<Intent | string> => {
    const intent = await startUpload(user, itemId);
    if (typeof intent === 'string') return intent;
    for (const [path, bytes] of [
      [intent.photoPath, PHOTO],
      [intent.thumbPath, THUMB],
    ] as const) {
      const status = await upload(user.idToken ?? '', path, bytes);
      if (status !== 200) return countDetail('httpStatus', status);
    }
    return intent;
  };
  const attach = (user: User | string, intentId: string) =>
    call('attachItemPhoto', user, { companyId: cid(), intentId, requestId: randomUUID() });
  const remove = (user: User | string, itemId: string) =>
    call('removeItemPhoto', user, { companyId: cid(), itemId, requestId: randomUUID() });
  const newItem = async (name: string) => {
    const res = await call('createItem', users.manager, {
      companyId: cid(),
      requestId: randomUUID(),
      item: {
        name,
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'each' },
        precision: 0,
        quantity: 1,
        minQuantity: null,
        custom: {},
      },
    });
    const id = res.body.result?.['id'];
    if (res.status !== 200 || typeof id !== 'string') return responseDetail(res);
    items[name] = id;
    return true;
  };

  /** Add, replace and remove on one item, as one member; every step checked. */
  const fullFlow = async (user: User, itemId: string): Promise<true | string> => {
    const first = await staged(user, itemId);
    if (typeof first === 'string') return first;
    const added = await attach(user, first.intentId);
    if (added.status !== 200) return responseDetail(added);
    if (added.body.result?.['applied'] !== true) return fixedDetail('photo-not-set');
    const one = await item(itemId);
    if (one.photo?.intentId !== first.intentId) return fixedDetail('photo-not-set');
    const served = await bare(one.photo.url);
    if (served.status !== 200) return countDetail('httpStatus', served.status);
    if (hasExif(served.bytes)) return fixedDetail('exif-kept');
    if (!folderMatches(first.intentId, await photoFolder(itemId)))
      return fixedDetail('orphan-files');

    const second = await staged(user, itemId);
    if (typeof second === 'string') return second;
    const replaced = await attach(user, second.intentId);
    if (replaced.status !== 200) return responseDetail(replaced);
    if (replaced.body.result?.['replaced'] !== true) return fixedDetail('photo-not-set');
    const two = await item(itemId);
    if (two.photo?.intentId !== second.intentId) return fixedDetail('photo-not-set');
    if (!isGone((await bare(one.photo.url)).status)) return fixedDetail('old-url-served');
    if ((await bare(two.photo.url)).status !== 200) return fixedDetail('photo-not-set');
    if (!folderMatches(second.intentId, await photoFolder(itemId)))
      return fixedDetail('orphan-files');
    if (two.version !== one.version) return fixedDetail('version-changed');

    const removed = await remove(user, itemId);
    if (removed.status !== 200) return responseDetail(removed);
    if (removed.body.result?.['removed'] !== true) return fixedDetail('unexpected-result');
    if ((await item(itemId)).photo !== undefined) return fixedDetail('photo-not-set');
    if (!isGone((await bare(two.photo.url)).status)) return fixedDetail('old-url-served');
    if (!folderMatches(undefined, await photoFolder(itemId))) return fixedDetail('orphan-files');
    if ((await stagingOf([first.intentId, second.intentId])).length > 0) {
      return fixedDetail('staging-left');
    }
    const audits = await photoAudits(itemId);
    const expected = ['item.photo_added', 'item.photo_removed', 'item.photo_replaced'];
    return (
      JSON.stringify(audits) === JSON.stringify(expected) ||
      countDetail('auditEntries', audits.length)
    );
  };

  /** The App Check item's photo (set by the upload line), used by the read and URL lines. */
  let appCheckPhoto: { intentId: string; url: string; path: string } | undefined;

  try {
    const setupOk = await check(CHECKS.setup, async () => {
      step = 'token-exchange';
      const exchanged = await postJson(
        `https://firebaseappcheck.googleapis.com/v1/projects/${cfg.projectNumber}/apps/${cfg.appId}:exchangeDebugToken?key=${cfg.apiKey}`,
        { debugToken: cfg.debugToken },
      );
      if (exchanged.status !== 200 || typeof exchanged.body['token'] !== 'string') {
        return countDetail('httpStatus', exchanged.status);
      }
      appCheck = exchanged.body['token'];
      for (const [role, user] of Object.entries(users)) {
        step = 'create-accounts';
        const made = await auth.createUser({
          email: user.email,
          password,
          emailVerified: true,
          displayName: `Cloud Check ${role}`,
        });
        user.uid = made.uid;
        step = 'sign-in';
        const signedIn = await postJson(
          `${IDENTITY}/accounts:signInWithPassword?key=${cfg.apiKey}`,
          { email: user.email, password, returnSecureToken: true },
        );
        if (signedIn.status !== 200 || typeof signedIn.body['idToken'] !== 'string') {
          return countDetail('httpStatus', signedIn.status);
        }
        user.idToken = signedIn.body['idToken'];
      }
      for (const [key, user] of [
        ['a', users.manager],
        ['b', users.outsider],
      ] as const) {
        step = 'create-company';
        const res = await call('createCompany', user, {
          name: `Cloud check ${runId} photos ${key}`,
          timezone: 'America/Toronto',
          requestId: randomUUID(),
        });
        const id = res.body.result?.['companyId'];
        if (res.status !== 200 || typeof id !== 'string') return responseDetail(res);
        companies[key] = id;
      }
      step = 'invite';
      const invited = await call('inviteMember', users.manager, {
        companyId: companies.a,
        email: users.employee.email,
        role: 'employee',
      });
      if (invited.status !== 200) return responseDetail(invited);
      step = 'accept-invite';
      const joined = await call('acceptInvite', users.employee, {
        companyId: companies.a,
        inviteId: invited.body.result?.['inviteId'],
        token: invited.body.result?.['token'],
      });
      if (joined.status !== 200) return responseDetail(joined);
      step = 'create-item';
      for (const name of ['Manager flow', 'Employee flow', 'App Check', 'Race', 'Archived']) {
        const made = await newItem(name);
        if (made !== true) return made;
      }
      return true;
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    await check(CHECKS.uploadAppCheck, async () => {
      const itemId = items['App Check'] ?? '';
      const intent = await startUpload(users.employee, itemId);
      if (typeof intent === 'string') return intent;
      const token = users.employee.idToken ?? '';
      const without = await upload(token, intent.photoPath, PHOTO, false);
      const control = await upload(token, intent.photoPath, PHOTO, true);
      const verdict = appCheckVerdict(without, control);
      if (verdict !== true) return fixedDetail(verdict);
      const thumb = await upload(token, intent.thumbPath, THUMB, true);
      if (thumb !== 200) return countDetail('httpStatus', thumb);
      const attached = await attach(users.employee, intent.intentId);
      if (attached.status !== 200) return responseDetail(attached);
      const photo = (await item(itemId)).photo;
      if (photo?.intentId !== intent.intentId) return fixedDetail('photo-not-set');
      appCheckPhoto = {
        intentId: intent.intentId,
        url: photo.url,
        path: itemPhotoPath(cid(), itemId, intent.intentId, 'photo.jpg'),
      };
      return true;
    });

    await check(CHECKS.readAppCheck, async () => {
      if (appCheckPhoto === undefined) return notRun;
      const token = users.employee.idToken ?? '';
      const without = await directRead(token, appCheckPhoto.path, false);
      const control = await directRead(token, appCheckPhoto.path, true);
      const verdict = appCheckVerdict(without, control);
      return verdict === true || fixedDetail(verdict);
    });

    await check(CHECKS.tokenUrl, async () => {
      if (appCheckPhoto === undefined) return notRun;
      const { status, bytes } = await bare(appCheckPhoto.url);
      if (status !== TOKEN_URL_DOCUMENTED_STATUS) return countDetail('httpStatus', status);
      return !hasExif(bytes) || fixedDetail('exif-kept');
    });

    await check(CHECKS.manager, () => fullFlow(users.manager, items['Manager flow'] ?? ''));
    await check(CHECKS.employee, () => fullFlow(users.employee, items['Employee flow'] ?? ''));

    await check(CHECKS.refusals, async () => {
      if (appCheckPhoto === undefined) return notRun;
      const itemId = items['App Check'] ?? '';
      // An outsider (a manager of another company): no intent, no direct read even with App Check.
      const outsider = await startUpload(users.outsider, itemId);
      if (outsider !== 'PERMISSION_DENIED') {
        return typeof outsider === 'string' ? outsider : fixedDetail('writes-allowed');
      }
      const outsiderRead = await directRead(users.outsider.idToken ?? '', appCheckPhoto.path, true);
      if (!isRefused(outsiderRead)) return countDetail('httpStatus', outsiderRead);
      // Forged tokens: the outsider's token rewritten to claim the employee, and unsigned.
      const { resigned, unsigned } = forgedTokens(
        users.outsider.idToken ?? '',
        users.employee.uid ?? '',
      );
      for (const forged of [resigned, unsigned]) {
        const res = await call('createUploadIntent', forged, {
          companyId: cid(),
          itemId,
          kind: 'item_photo',
          requestId: randomUUID(),
        });
        if (res.status !== 401)
          return res.status === 200 ? fixedDetail('writes-allowed') : responseDetail(res);
        const read = await directRead(forged, appCheckPhoto.path, true);
        if (!isRefused(read)) return countDetail('httpStatus', read);
        const put = await upload(
          forged,
          stagingPhotoPath(cid(), `forged${runId}`, 'photo.jpg'),
          PHOTO,
        );
        if (!isRefused(put)) return countDetail('httpStatus', put);
      }
      // An expired intent: Storage refuses its upload, nothing is written.
      const expiring = await startUpload(users.employee, itemId);
      if (typeof expiring === 'string') return expiring;
      await jobCompanyCollection(cid(), 'uploadIntents')
        .doc(expiring.intentId)
        .update({ expiresAt: Timestamp.fromMillis(Date.now() - 60_000) });
      const late = await upload(users.employee.idToken ?? '', expiring.photoPath, PHOTO);
      if (!isRefused(late)) return countDetail('httpStatus', late);
      if ((await stagingOf([expiring.intentId])).length > 0) return fixedDetail('staging-left');
      // A used intent: attaching it again changes nothing and adds no audit entry; once the
      // photo is replaced, the old intent is UPLOAD_EXPIRED; someone else's is not found.
      const before = await photoAudits(itemId);
      const again = await attach(users.employee, appCheckPhoto.intentId);
      if (again.status !== 200 || again.body.result?.['applied'] !== false) {
        return again.status === 200 ? fixedDetail('second-photo') : responseDetail(again);
      }
      const others = await attach(users.manager, appCheckPhoto.intentId);
      if (others.body.error?.message !== 'ENTRY_NOT_FOUND') return responseDetail(others);
      const next = await staged(users.employee, itemId);
      if (typeof next === 'string') return next;
      if ((await attach(users.employee, next.intentId)).status !== 200)
        return fixedDetail('photo-not-set');
      const stale = await attach(users.employee, appCheckPhoto.intentId);
      if (stale.body.error?.message !== 'UPLOAD_EXPIRED') return responseDetail(stale);
      const after = await photoAudits(itemId);
      // The upload line's "added", and this line's one "replaced": nothing else.
      if (after.length !== before.length + 1) return countDetail('auditEntries', after.length);
      return folderMatches(next.intentId, await photoFolder(itemId)) || fixedDetail('orphan-files');
    });

    await check(CHECKS.race, async () => {
      const itemId = items['Race'] ?? '';
      const [one, two] = await Promise.all([
        staged(users.manager, itemId),
        staged(users.employee, itemId),
      ]);
      if (typeof one === 'string') return one;
      if (typeof two === 'string') return two;
      const results: Response[] = await Promise.all([
        attach(users.manager, one.intentId),
        attach(users.employee, two.intentId),
      ]);
      const failed = results.find((r) => r.status !== 200);
      if (failed !== undefined) return responseDetail(failed);
      const verdict = raceVerdict(
        (await item(itemId)).photo?.intentId,
        [one.intentId, two.intentId],
        await photoFolder(itemId),
        await stagingOf([one.intentId, two.intentId]),
      );
      if (verdict !== true) return fixedDetail(verdict);
      const audits = await photoAudits(itemId);
      return (
        JSON.stringify(audits) === JSON.stringify(['item.photo_added', 'item.photo_replaced']) ||
        countDetail('auditEntries', audits.length)
      );
    });

    await check(CHECKS.archived, async () => {
      const itemId = items['Archived'] ?? '';
      const ready = await staged(users.employee, itemId);
      if (typeof ready === 'string') return ready;
      const archived = await call('archiveItem', users.manager, { companyId: cid(), id: itemId });
      if (archived.status !== 200) return responseDetail(archived);
      const attachRes = await attach(users.employee, ready.intentId);
      if (attachRes.body.error?.message !== 'ITEM_ARCHIVED') return responseDetail(attachRes);
      const intent = await startUpload(users.employee, itemId);
      if (intent !== 'ITEM_ARCHIVED')
        return typeof intent === 'string' ? intent : fixedDetail('writes-allowed');
      const removed = await remove(users.manager, itemId);
      if (removed.body.error?.message !== 'ITEM_ARCHIVED') return responseDetail(removed);
      if ((await item(itemId)).photo !== undefined) return fixedDetail('writes-allowed');
      if (!folderMatches(undefined, await photoFolder(itemId))) return fixedDetail('orphan-files');
      return (await stagingOf([ready.intentId])).length === 0 || fixedDetail('staging-left');
    });
  } finally {
    let cleaned = true;
    let cleanupFailure: string | undefined;
    for (const id of [companies.a, companies.b]) {
      if (id === undefined) continue;
      try {
        await db.recursiveDelete(jobCompanyDoc(id));
        for (const prefix of companyStoragePrefixes(id)) {
          await bucket.deleteFiles({ prefix, force: true });
          const [left] = await bucket.getFiles({ prefix });
          if (left.length > 0) cleaned = false;
        }
      } catch (error) {
        cleaned = false;
        cleanupFailure ??= exceptionDetail('cleanup', error);
      }
    }
    for (const user of Object.values(users)) {
      if (user.uid === undefined) continue;
      try {
        await db.recursiveDelete(db.collection('users').doc(user.uid));
        await auth.deleteUser(user.uid);
      } catch (error) {
        cleaned = false;
        cleanupFailure ??= exceptionDetail('cleanup', error);
      }
    }
    report(
      'cleanup: both test companies, their Storage files and the three accounts deleted',
      cleaned,
      cleanupFailure ?? fixedDetail('storage-left'),
    );
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
  }
}

main().catch((error: unknown) => {
  // A refusal explains itself; anything else is reported without its message.
  say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));
  process.exitCode = 1;
});
