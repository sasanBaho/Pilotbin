#!/usr/bin/env node
// Cloud check for import upload, parse, preview, saved mappings and the commit (D-143, D-144,
// D-153, D-166): CLOUD_DEV_RUNBOOK §55, §56, §62 and §63, automated.
//
//   node scripts/operator/dist/cloud-check-imports.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates two throwaway accounts (a manager, and an
// employee who joins by invite) and one company, and proves on the real services:
// - a manager uploads a small xlsx with the job's intent, and startParse lists its sheet;
// - runPreview classifies it (two New rows) into row documents the manager reads, writing no item
//   (D-144);
// - a manager saves a mapping, lists it through the rules (the employee can't), and deletes it;
// - the employee is refused by createImportJob and, uploading to the manager's path, by Storage;
// - a second job while one is open is refused (IMPORT_IN_PROGRESS, naming the open job);
// - cancel deletes the source and frees the lock;
// - a zip bomb is refused with IMPORT_FILE_UNSAFE, its file deleted and the lock freed;
// - a manager previews and commits a small file (D-153): a new item, an update, and a row whose
//   item changed after the preview (Changed meanwhile, not overwritten); the items, their import
//   movements and audit entries, the import.completed event, and the lock freed;
// - the owner's staging case (D-166): a file of new items in two units (`box`, `litre`) committed
//   under "add" (with an update, 3 + 5, and a row in an unknown unit that is never imported) and
//   under "ignore": each new item starts at the file's quantity under add and at 0 under ignore,
//   with its import movement, and the lock is freed.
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
  importJobDocSchema,
  importSourcePath,
  type CompanyId,
  type ImportJobDoc,
} from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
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
import { askPassword, CHECK_PROJECT, guard, postJson, say } from './cloud-check-common';
import { Refusal } from './guards';
import {
  ADD_CHECK_ROWS,
  CHECK_SHEET_NAME,
  COMMIT_CHECK_ROWS,
  checkWorkbook,
  checkZipBomb,
  IGNORE_CHECK_ROWS,
} from './import-fixtures';
import { isRefused } from './photo-check-rules';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const STORAGE = 'https://firebasestorage.googleapis.com/v0/b';
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const BUCKET_PATTERN = /^pilotbin-dev\.(firebasestorage\.app|appspot\.com)$/;

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, two accounts, a company, an employee by invite',
  parse:
    'a manager uploads a small xlsx with its intent; startParse lists its sheet and uses up the intent',
  preview:
    'runPreview classifies the file: two New rows in a row document the manager reads; no item written',
  templates:
    'a manager saves a mapping, lists it through the rules (the employee is refused) and deletes it',
  employee: 'an employee is refused by createImportJob, and by Storage on the manager’s path',
  second: 'a second job while one is open is refused with IMPORT_IN_PROGRESS, naming the open job',
  cancel: 'cancel deletes the source and frees the lock: a new job can start',
  bomb: 'a zip bomb is refused with IMPORT_FILE_UNSAFE: the job failed, its file deleted, the lock freed',
  commit:
    'a manager commits a previewed file through Cloud Tasks: a new item, an update, a row changed meanwhile left alone; movements, audit, one event, the lock freed; the result on the import, and its final report downloads',
  commitAdd:
    'add: new items in two units start at the file quantity (40 box, 6.5 litre), an update adds (3 + 5), the unknown unit is not imported; movements, the lock freed',
  commitIgnore:
    'ignore: new items in two units start at 0, with their import movements; the lock freed',
} as const;

interface User {
  email: string;
  uid?: string;
  idToken?: string;
}

interface Upload {
  jobId: string;
  path: string;
  contentType: string;
}

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';

async function main(): Promise<void> {
  // Checked first, so a wrong bucket is refused before anything else.
  const bucketName = process.env['NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET'] ?? '';
  if (!BUCKET_PATTERN.test(bucketName)) {
    throw new Refusal(
      'Refusing: NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET must be the pilotbin-dev default bucket.',
    );
  }
  const cfg = guard(
    'cloud-check-imports',
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  const password = await askPassword('Password for the two throwaway accounts');

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth();
  const db = getFirestore();
  const bucket = getStorage().bucket(bucketName);
  const runId = randomUUID().slice(0, 8);
  const users: Record<'manager' | 'employee', User> = {
    manager: { email: `cloud-check-${runId}-imports-manager@example.com` },
    employee: { email: `cloud-check-${runId}-imports-employee@example.com` },
  };
  let company: CompanyId | undefined;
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

  const call = (name: string, user: User, data: unknown) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { Authorization: `Bearer ${user.idToken ?? ''}`, 'X-Firebase-AppCheck': appCheck },
    );
  const cid = () => company as CompanyId;
  /** An upload as the web app makes it (Storage REST, with App Check and the content type). */
  const upload = async (user: User, target: Upload, bytes: Buffer) =>
    (
      await fetch(`${STORAGE}/${bucketName}/o?name=${encodeURIComponent(target.path)}`, {
        method: 'POST',
        headers: {
          Authorization: `Firebase ${user.idToken ?? ''}`,
          'X-Firebase-AppCheck': appCheck,
          'Content-Type': target.contentType,
        },
        body: bytes,
      })
    ).status;
  const newJob = async (user: User): Promise<Upload | string> => {
    const res = await call('createImportJob', user, {
      companyId: cid(),
      requestId: randomUUID(),
      fileName: 'cloud-check.xlsx',
      sizeBytes: 4096,
      kind: 'xlsx',
    });
    if (res.status !== 200) return responseDetail(res);
    const result = res.body.result as
      { jobId?: unknown; upload?: { path?: unknown; contentType?: unknown } } | undefined;
    const { jobId } = result ?? {};
    const path = result?.upload?.path;
    const contentType = result?.upload?.contentType;
    if (typeof jobId !== 'string' || typeof path !== 'string' || typeof contentType !== 'string') {
      return fixedDetail('unexpected-result');
    }
    if (path !== importSourcePath(cid(), jobId)) return fixedDetail('wrong-job');
    return { jobId, path, contentType };
  };
  const parse = (jobId: string) =>
    call('startParse', users.manager, { companyId: cid(), jobId, requestId: randomUUID() });
  const cancel = (jobId: string) =>
    call('cancelImport', users.manager, { companyId: cid(), jobId, requestId: randomUUID() });
  const job = async (jobId: string): Promise<ImportJobDoc> =>
    importJobDocSchema.parse(
      (await jobCompanyCollection(cid(), 'importJobs').doc(jobId).get()).data(),
    );
  const intentUsed = async (jobId: string) =>
    (await jobCompanyCollection(cid(), 'uploadIntents').doc(jobId).get()).get('used') === true;
  const sourceLeft = async (jobId: string) =>
    (await bucket.file(importSourcePath(cid(), jobId)).exists())[0];
  const lockFree = async () =>
    !(await jobCompanyCollection(cid(), 'meta').doc('importLock').get()).exists;

  /** An item in boxes, made by the manager as the app makes one; its ID, or null. */
  const item = async (name: string, sku: string, quantity: number) => {
    const res = await call('createItem', users.manager, {
      companyId: cid(),
      requestId: randomUUID(),
      item: {
        name,
        sku,
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'box' },
        precision: 0,
        quantity,
        minQuantity: null,
        custom: {},
      },
    });
    const id = res.body.result?.['id'];
    return res.status === 200 && typeof id === 'string' ? id : null;
  };
  /**
   * Uploads, previews and commits a file under the quantity mode, and waits for the commit to end.
   * The job as it ended, or a detail. A commit that doesn't end is cancelled, so the lock is freed
   * for the next line.
   */
  const commitFile = async (
    rows: readonly (readonly string[])[],
    quantityMode: 'set' | 'add' | 'ignore',
    expected: { new: number; updated: number; problem: number },
  ): Promise<{ jobId: string; ended: ImportJobDoc } | string> => {
    const made = await newJob(users.manager);
    if (typeof made === 'string') return made;
    const status = await upload(users.manager, made, checkWorkbook(rows));
    if (status !== 200) return countDetail('httpStatus', status);
    const parsed = await parse(made.jobId);
    if (parsed.status !== 200) return responseDetail(parsed);
    const previewed = await call('runPreview', users.manager, {
      companyId: cid(),
      jobId: made.jobId,
      requestId: randomUUID(),
      config: {
        sheetName: CHECK_SHEET_NAME,
        headerRow: 1,
        mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
        matchKey: 'sku',
        existing: 'update',
        createNew: true,
        quantityMode,
        decimalSeparator: '.',
        unknownRefs: 'create',
      },
    });
    const summary = previewed.body.result?.['summary'] as
      { new?: number; updated?: number; problem?: number } | undefined;
    if (
      summary?.new !== expected.new ||
      summary.updated !== expected.updated ||
      summary.problem !== expected.problem
    ) {
      await cancel(made.jobId);
      return fixedDetail('not-previewed');
    }
    const committed = await call('commitImport', users.manager, {
      companyId: cid(),
      jobId: made.jobId,
      requestId: randomUUID(),
    });
    if (committed.status !== 200) {
      await cancel(made.jobId);
      return responseDetail(committed);
    }
    let ended = await job(made.jobId);
    for (let i = 0; i < 120 && ended.status === 'committing'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      ended = await job(made.jobId);
    }
    if (ended.status !== 'completed' && ended.status !== 'completed_with_errors') {
      // Paused (every task failed) or still running: free the lock for the next line.
      await cancel(made.jobId);
      return fixedDetail('not-committed');
    }
    return { jobId: made.jobId, ended };
  };
  /** The item with this SKU, or undefined (never more than one). */
  const bySku = async (sku: string) => {
    const found = await jobCompanyCollection(cid(), 'items')
      .where('skuLower', '==', sku.toLowerCase())
      .get();
    return found.size === 1 ? found.docs[0] : undefined;
  };
  /** Which of the job's rows have an import movement, as `true`/`false` in row order. */
  const movedRows = async (jobId: string, rowNos: readonly number[]) =>
    (
      await Promise.all(
        rowNos.map(
          async (rowNo) =>
            (
              await jobCompanyCollection(cid(), 'stockMovements')
                .doc(`imp_${jobId}_${String(rowNo)}`)
                .get()
            ).exists,
        ),
      )
    ).join();

  /** The open job of the parse line, which the second-job and cancel lines use. */
  let open: Upload | undefined;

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
      step = 'create-company';
      const res = await call('createCompany', users.manager, {
        name: `Cloud check ${runId} imports`,
        timezone: 'America/Toronto',
        requestId: randomUUID(),
      });
      const id = res.body.result?.['companyId'];
      if (res.status !== 200 || typeof id !== 'string') return responseDetail(res);
      company = id;
      step = 'invite';
      const invited = await call('inviteMember', users.manager, {
        companyId: company,
        email: users.employee.email,
        role: 'employee',
      });
      if (invited.status !== 200) return responseDetail(invited);
      step = 'accept-invite';
      const joined = await call('acceptInvite', users.employee, {
        companyId: company,
        inviteId: invited.body.result?.['inviteId'],
        token: invited.body.result?.['token'],
      });
      return joined.status === 200 || responseDetail(joined);
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    await check(CHECKS.parse, async () => {
      const created = await newJob(users.manager);
      if (typeof created === 'string') return created;
      open = created;
      const status = await upload(users.manager, created, checkWorkbook());
      if (status !== 200) return countDetail('httpStatus', status);
      const parsed = await parse(created.jobId);
      if (parsed.status !== 200) return responseDetail(parsed);
      if (parsed.body.result?.['status'] !== 'needs_mapping')
        return fixedDetail('unexpected-result');
      const stored = await job(created.jobId);
      const sheet = stored.sheets?.[0];
      if (
        stored.sheets?.length !== 1 ||
        sheet?.name !== CHECK_SHEET_NAME ||
        sheet.headerRow !== 1
      ) {
        return fixedDetail('sheet-not-listed');
      }
      if (!(await intentUsed(created.jobId))) return fixedDetail('intent-not-used');
      // Used up: Storage refuses another upload to the path.
      const again = await upload(users.manager, created, checkWorkbook());
      return isRefused(again) || countDetail('httpStatus', again);
    });

    await check(CHECKS.preview, async () => {
      if (open === undefined) return notRun;
      const res = await call('runPreview', users.manager, {
        companyId: cid(),
        jobId: open.jobId,
        requestId: randomUUID(),
        config: {
          sheetName: CHECK_SHEET_NAME,
          headerRow: 1,
          mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
          matchKey: 'sku',
          existing: 'update',
          createNew: true,
          quantityMode: 'set',
          decimalSeparator: '.',
          unknownRefs: 'create',
        },
      });
      if (res.status !== 200) return responseDetail(res);
      const summary = res.body.result?.['summary'] as
        { new?: number; problem?: number } | undefined;
      if (res.body.result?.['status'] !== 'preview_ready' || summary?.new !== 2) {
        return fixedDetail('not-previewed');
      }
      if (summary.problem !== 0) return countDetail('items', summary.problem ?? 0);
      // The manager reads the row document through the rules, as the screens will.
      const rows = await fetch(
        `${FIRESTORE}/companies/${cid()}/importJobs/${open.jobId}/rows/create_0001`,
        {
          headers: {
            Authorization: `Bearer ${users.manager.idToken ?? ''}`,
            'X-Firebase-AppCheck': appCheck,
          },
        },
      );
      if (rows.status !== 200) return countDetail('httpStatus', rows.status);
      const items = (await jobCompanyCollection(cid(), 'items').count().get()).data().count;
      return items === 0 || countDetail('items', items);
    });

    await check(CHECKS.templates, async () => {
      step = 'save-template';
      const saved = await call('saveImportTemplate', users.manager, {
        companyId: cid(),
        requestId: randomUUID(),
        name: 'Cloud check mapping',
        mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
        headerSignature: 'h1-0123456789abcdef',
        matchKey: 'sku',
      });
      const templateId = saved.body.result?.['templateId'];
      if (saved.status !== 200 || typeof templateId !== 'string') return responseDetail(saved);
      step = 'list-templates';
      const list = (user: User) =>
        fetch(`${FIRESTORE}/companies/${cid()}/importTemplates`, {
          headers: {
            Authorization: `Bearer ${user.idToken ?? ''}`,
            'X-Firebase-AppCheck': appCheck,
          },
        });
      const listed = await list(users.manager);
      if (listed.status !== 200) return countDetail('httpStatus', listed.status);
      const body = (await listed.json()) as { documents?: Array<{ name?: string }> };
      const names = (body.documents ?? []).map((d) => d.name ?? '');
      if (names.length !== 1 || !names[0]?.endsWith(`/importTemplates/${templateId}`)) {
        return fixedDetail('template-not-listed');
      }
      const employee = await list(users.employee);
      if (!isRefused(employee.status)) return countDetail('httpStatus', employee.status);
      step = 'delete-template';
      const deleted = await call('deleteImportTemplate', users.manager, {
        companyId: cid(),
        requestId: randomUUID(),
        templateId,
      });
      if (deleted.status !== 200 || deleted.body.result?.['deleted'] !== true) {
        return responseDetail(deleted);
      }
      const left = (await jobCompanyCollection(cid(), 'importTemplates').count().get()).data()
        .count;
      return left === 0 || countDetail('documents', left);
    });

    await check(CHECKS.employee, async () => {
      if (open === undefined) return notRun;
      const refused = await call('createImportJob', users.employee, {
        companyId: cid(),
        requestId: randomUUID(),
        fileName: 'x.xlsx',
        sizeBytes: 10,
        kind: 'xlsx',
      });
      if (refused.body.error?.message !== 'PERMISSION_DENIED') {
        return refused.status === 200 ? fixedDetail('writes-allowed') : responseDetail(refused);
      }
      // The manager's job is open with its intent used; a fresh intent is needed to tell the
      // rule's manager check apart: the open job is cancelled first, then a new one is made.
      const cancelled = await cancel(open.jobId);
      if (cancelled.status !== 200) return responseDetail(cancelled);
      const fresh = await newJob(users.manager);
      if (typeof fresh === 'string') return fresh;
      open = fresh;
      const status = await upload(users.employee, fresh, checkWorkbook());
      if (!isRefused(status)) return countDetail('httpStatus', status);
      return !(await sourceLeft(fresh.jobId)) || fixedDetail('writes-allowed');
    });

    await check(CHECKS.second, async () => {
      if (open === undefined) return notRun;
      const res = await call('createImportJob', users.manager, {
        companyId: cid(),
        requestId: randomUUID(),
        fileName: 'second.xlsx',
        sizeBytes: 10,
        kind: 'xlsx',
      });
      if (res.body.error?.message !== 'IMPORT_IN_PROGRESS') {
        return res.status === 200 ? fixedDetail('writes-allowed') : responseDetail(res);
      }
      const details = (res.body.error as { details?: { jobId?: unknown } }).details;
      return details?.jobId === open.jobId || fixedDetail('wrong-job');
    });

    await check(CHECKS.cancel, async () => {
      if (open === undefined) return notRun;
      const status = await upload(users.manager, open, checkWorkbook());
      if (status !== 200) return countDetail('httpStatus', status);
      const res = await cancel(open.jobId);
      if (res.status !== 200) return responseDetail(res);
      if ((await job(open.jobId)).status !== 'cancelled') return fixedDetail('not-cancelled');
      if (await sourceLeft(open.jobId)) return fixedDetail('source-left');
      if (!(await lockFree())) return fixedDetail('lock-not-freed');
      const next = await newJob(users.manager);
      if (typeof next === 'string') return next;
      const ended = await cancel(next.jobId);
      return ended.status === 200 || responseDetail(ended);
    });

    await check(CHECKS.bomb, async () => {
      const bomb = await newJob(users.manager);
      if (typeof bomb === 'string') return bomb;
      const status = await upload(users.manager, bomb, checkZipBomb());
      if (status !== 200) return countDetail('httpStatus', status);
      const res = await parse(bomb.jobId);
      if (res.status !== 200) return responseDetail(res);
      if (
        res.body.result?.['status'] !== 'failed' ||
        res.body.result['errorCode'] !== 'IMPORT_FILE_UNSAFE'
      ) {
        return fixedDetail('not-failed');
      }
      const stored = await job(bomb.jobId);
      if (stored.status !== 'failed' || stored.errorCode !== 'IMPORT_FILE_UNSAFE') {
        return fixedDetail('not-failed');
      }
      if (await sourceLeft(bomb.jobId)) return fixedDetail('source-left');
      return (await lockFree()) || fixedDetail('lock-not-freed');
    });
    await check(CHECKS.commit, async () => {
      step = 'commit-items';
      const a = await item('Cloud ink A', 'CC-A', 3);
      const b = await item('Cloud ink B', 'CC-B', 5);
      if (a === null || b === null) return fixedDetail('no-item-id');

      step = 'commit-preview';
      const made = await newJob(users.manager);
      if (typeof made === 'string') return made;
      const status = await upload(users.manager, made, checkWorkbook(COMMIT_CHECK_ROWS));
      if (status !== 200) return countDetail('httpStatus', status);
      const parsed = await parse(made.jobId);
      if (parsed.status !== 200) return responseDetail(parsed);
      const previewed = await call('runPreview', users.manager, {
        companyId: cid(),
        jobId: made.jobId,
        requestId: randomUUID(),
        config: {
          sheetName: CHECK_SHEET_NAME,
          headerRow: 1,
          mapping: { name: 0, sku: 1, quantity: 2, unit: 3 },
          matchKey: 'sku',
          existing: 'update',
          createNew: true,
          quantityMode: 'set',
          decimalSeparator: '.',
          unknownRefs: 'create',
        },
      });
      const summary = previewed.body.result?.['summary'] as
        { new?: number; updated?: number } | undefined;
      if (summary?.new !== 1 || summary.updated !== 2) return fixedDetail('not-previewed');
      // After the preview, someone changes CC-B's stock: its row must not overwrite it.
      const adjusted = await call('adjustStock', users.manager, {
        companyId: cid(),
        requestId: randomUUID(),
        itemId: b,
        mode: 'delta',
        delta: 1,
      });
      if (adjusted.status !== 200) return responseDetail(adjusted);

      step = 'commit-wait';
      const committed = await call('commitImport', users.manager, {
        companyId: cid(),
        jobId: made.jobId,
        requestId: randomUUID(),
      });
      if (committed.status !== 200) return responseDetail(committed);
      let ended = await job(made.jobId);
      for (let i = 0; i < 120 && ended.status === 'committing'; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        ended = await job(made.jobId);
      }
      if (ended.status !== 'completed_with_errors') return fixedDetail('not-committed');
      const { progress } = ended;
      if (progress?.applied !== 2 || progress.conflicts !== 1 || progress.failed !== 0) {
        return fixedDetail('row-not-applied');
      }
      const items = jobCompanyCollection(cid(), 'items');
      const quantityOf = async (id: string) =>
        (await items.doc(id).get()).get('quantity') as unknown;
      if ((await quantityOf(a)) !== 9) return fixedDetail('row-not-applied');
      // 5 + 1, never the file's 7.
      if ((await quantityOf(b)) !== 6) return fixedDetail('not-changed-meanwhile');
      const fresh = await items.where('skuLower', '==', 'cc-new').get();
      const newId = fresh.docs[0]?.id;
      if (fresh.size !== 1 || fresh.docs[0]?.get('quantity') !== 4 || newId === undefined) {
        return fixedDetail('row-not-applied');
      }
      // History: the import movements of the two applied rows, none for the changed one.
      const movements = jobCompanyCollection(cid(), 'stockMovements');
      const moved = await Promise.all(
        [2, 3, 4].map(
          async (rowNo) => (await movements.doc(`imp_${made.jobId}_${String(rowNo)}`).get()).exists,
        ),
      );
      if (moved.join() !== 'true,false,true') return fixedDetail('history-missing');
      const audits = await jobCompanyCollection(cid(), 'auditLog')
        .where('action', '==', 'item.imported')
        .get();
      const audited = new Set(audits.docs.map((d) => d.get('targetId') as unknown));
      if (audits.size !== 2 || !audited.has(a) || !audited.has(newId)) {
        return fixedDetail('history-missing');
      }
      const event = await jobCompanyCollection(cid(), 'events')
        .doc(`import_completed_${made.jobId}`)
        .get();
      if (!event.exists) return fixedDetail('event-missing');
      // The manager reads the results through the rules, as the result screen will.
      const rows = await fetch(
        `${FIRESTORE}/companies/${cid()}/importJobs/${made.jobId}/rows/update_0001`,
        {
          headers: {
            Authorization: `Bearer ${users.manager.idToken ?? ''}`,
            'X-Firebase-AppCheck': appCheck,
          },
        },
      );
      if (rows.status !== 200) return countDetail('httpStatus', rows.status);
      if (!(await lockFree())) return fixedDetail('lock-not-freed');

      // D-159: the result on the job, and the final report, which a clean preview's commit
      // writes (the row changed meanwhile) and the manager can now download.
      step = 'commit-result';
      const result = ended.result;
      if (
        result?.created !== 1 ||
        result.updated !== 1 ||
        result.changedMeanwhile !== 1 ||
        result.notApplied[0]?.status !== 'conflict'
      ) {
        return fixedDetail('result-missing');
      }
      let reportRows = result.reportRows;
      for (let i = 0; i < 30 && reportRows === undefined; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        reportRows = (await job(made.jobId)).result?.reportRows;
      }
      if (reportRows !== 1) return fixedDetail('result-missing');
      const download = await call('downloadImportReport', users.manager, {
        companyId: cid(),
        jobId: made.jobId,
        requestId: randomUUID(),
      });
      if (download.status !== 200) return fixedDetail('report-not-downloaded');
      return true;
    });

    // D-166: new items under add and ignore, which the commit refused before the fix (every task
    // failed with quantity_mode_mismatch and the job paused).
    await check(CHECKS.commitAdd, async () => {
      const base = await item('Cloud base', 'CC-BASE', 3);
      if (base === null) return fixedDetail('no-item-id');
      const done = await commitFile(ADD_CHECK_ROWS, 'add', { new: 2, updated: 1, problem: 1 });
      if (typeof done === 'string') return done;
      const { progress } = done.ended;
      if (
        done.ended.status !== 'completed_with_errors' ||
        progress?.applied !== 3 ||
        progress.conflicts !== 0 ||
        progress.failed !== 0
      ) {
        return fixedDetail('row-not-applied');
      }
      const gloves = await bySku('CC-ADD-1');
      const primer = await bySku('CC-ADD-2');
      if (gloves?.get('quantity') !== 40 || gloves.get('unit') !== 'box') {
        return fixedDetail('row-not-applied');
      }
      if (primer?.get('quantity') !== 6.5 || primer.get('unit') !== 'litre') {
        return fixedDetail('row-not-applied');
      }
      if ((await jobCompanyCollection(cid(), 'items').doc(base).get()).get('quantity') !== 8) {
        return fixedDetail('row-not-applied');
      }
      // The pcs row was a Problem: never imported.
      if ((await bySku('CC-ADD-3')) !== undefined) return fixedDetail('row-not-applied');
      if ((await movedRows(done.jobId, [2, 3, 4, 5])) !== 'true,true,true,false') {
        return fixedDetail('history-missing');
      }
      return (await lockFree()) || fixedDetail('lock-not-freed');
    });

    await check(CHECKS.commitIgnore, async () => {
      const done = await commitFile(IGNORE_CHECK_ROWS, 'ignore', {
        new: 2,
        updated: 0,
        problem: 0,
      });
      if (typeof done === 'string') return done;
      const { progress } = done.ended;
      if (done.ended.status !== 'completed' || progress?.applied !== 2 || progress.failed !== 0) {
        return fixedDetail('row-not-applied');
      }
      const tape = await bySku('CC-IGN-1');
      const solvent = await bySku('CC-IGN-2');
      if (tape?.get('quantity') !== 0 || tape.get('unit') !== 'box') {
        return fixedDetail('row-not-applied');
      }
      if (solvent?.get('quantity') !== 0 || solvent.get('unit') !== 'litre') {
        return fixedDetail('row-not-applied');
      }
      if ((await movedRows(done.jobId, [2, 3])) !== 'true,true') {
        return fixedDetail('history-missing');
      }
      return (await lockFree()) || fixedDetail('lock-not-freed');
    });
  } finally {
    let cleaned = true;
    let cleanupFailure: string | undefined;
    if (company !== undefined) {
      try {
        await db.recursiveDelete(jobCompanyDoc(company));
        for (const prefix of companyStoragePrefixes(company)) {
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
      'cleanup: the test company, its Storage and import files, and the two accounts deleted',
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
