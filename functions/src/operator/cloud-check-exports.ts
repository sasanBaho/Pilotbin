#!/usr/bin/env node
// Cloud check for the Excel export (D-173): CLOUD_DEV_RUNBOOK §64, automated.
//
//   node scripts/operator/dist/cloud-check-exports.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates two throwaway accounts (a manager, and an
// employee who joins by invite) and one company, and proves on the real services:
// - the manager's export comes back as an .xlsx that our own import reader reads: the items, the
//   unit cost, a name that starts like a formula kept as text; one `export.created` entry;
// - with history, a second sheet holds every stock change of the period, the note included;
// - the employee is refused (PERMISSION_DENIED) and nothing more is audited;
// - the largest answer: 6,500 items with long descriptions make a file of about 9.5 MB
//   (12.7 MB in base64), which must come back whole: the real response size of the callable.
// It deletes everything it made, even when a check fails. It never runs against production.
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the public web config, as in
//   apps/web/.env.cloud.local (source that file).
// - The password for the two throwaway accounts, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line per check, and nothing else.
// Details come only from scripts/lib/check-detail.mjs. Exit 0 only when every check passed.
import { randomBytes, randomUUID } from 'node:crypto';

import { FUNCTIONS_REGION, itemDocSchema, nameKey, type CompanyId } from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from '../../../scripts/lib/check-detail.mjs';
import { jobCompanyCollection, jobCompanyDoc } from '../core/repo';
import { readImportSheet } from '../features/imports/reader';
import { askPassword, CHECK_PROJECT, guard, postJson, say } from './cloud-check-common';
import { Refusal } from './guards';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const CAPS = { fileBytes: 10 * 1024 * 1024, rows: 10_000 };
/** Random base64 compresses to about 3/4: 6,500 × 2,000 characters is a file of about 9.5 MB. */
const LARGE_ITEMS = 6_500;
const LARGE_TEXT = 2_000;
/** The file must be at least this big for the check to prove anything about the response. */
const LARGE_MIN_BYTES = 9 * 1024 * 1024;

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, a manager and an employee (by invite), a company, two items',
  exportItems:
    "items: the manager's file reads back (names, SKU, quantity, unit cost, formula-like text kept); one export.created entry",
  exportHistory: 'history: a second sheet with every stock change of the period, the note included',
  employee: 'an employee is refused (PERMISSION_DENIED); nothing more is audited',
  exportLargest: 'the largest answer: a file of about 9.5 MB (12.7 MB in base64) comes back whole',
} as const;

interface Account {
  email: string;
  name: string;
  uid?: string;
  idToken?: string;
}

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';

async function main(): Promise<void> {
  const cfg = guard(
    'cloud-check-exports',
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  const password = await askPassword('Password for the two throwaway accounts');

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth();
  const db: Firestore = getFirestore();
  const runId = randomUUID().slice(0, 8);
  const manager: Account = {
    email: `cloud-check-${runId}-exports-m@example.com`,
    name: 'Cloud Check Manager',
  };
  const employee: Account = {
    email: `cloud-check-${runId}-exports-e@example.com`,
    name: 'Cloud Check Employee',
  };
  let companyId: CompanyId | undefined;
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

  const call = (who: Account, name: string, data: unknown) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { Authorization: `Bearer ${who.idToken ?? ''}`, 'X-Firebase-AppCheck': appCheck },
    );
  const companyRef = () => jobCompanyDoc(companyId as CompanyId);
  const exportsAudited = async () =>
    (await companyRef().collection('auditLog').where('action', '==', 'export.created').get()).size;
  const exportAs = (who: Account, history: string) =>
    call(who, 'exportData', {
      companyId,
      requestId: randomUUID(),
      history,
      includeArchived: false,
    });
  /** The answer's file, read by our own import reader; null when there is none. */
  const fileOf = (result: Record<string, unknown> | undefined): Buffer | null =>
    typeof result?.['contentBase64'] === 'string'
      ? Buffer.from(result['contentBase64'], 'base64')
      : null;
  const signIn = async (who: Account): Promise<true | string> => {
    const created = await auth.createUser({
      email: who.email,
      password,
      emailVerified: true,
      displayName: who.name,
    });
    who.uid = created.uid;
    const signedIn = await postJson(`${IDENTITY}/accounts:signInWithPassword?key=${cfg.apiKey}`, {
      email: who.email,
      password,
      returnSecureToken: true,
    });
    if (signedIn.status !== 200 || typeof signedIn.body['idToken'] !== 'string') {
      return countDetail('httpStatus', signedIn.status);
    }
    who.idToken = signedIn.body['idToken'];
    return true;
  };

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
      step = 'create-accounts';
      for (const who of [manager, employee]) {
        const signed = await signIn(who);
        if (signed !== true) return signed;
      }
      step = 'create-company';
      const res = await call(manager, 'createCompany', {
        name: `Cloud check ${runId}`,
        timezone: 'America/Toronto',
        requestId: randomUUID(),
      });
      if (res.status !== 200) return responseDetail(res);
      const id = res.body.result?.['companyId'];
      if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return fixedDetail('no-company-id');
      companyId = id;
      step = 'invite';
      const invited = await call(manager, 'inviteMember', {
        companyId,
        email: employee.email,
        role: 'employee',
      });
      if (invited.status !== 200) return responseDetail(invited);
      step = 'accept-invite';
      const accepted = await call(employee, 'acceptInvite', {
        companyId,
        inviteId: invited.body.result?.['inviteId'],
        token: invited.body.result?.['token'],
      });
      if (accepted.status !== 200) return responseDetail(accepted);
      step = 'create-item';
      const item = async (fields: Record<string, unknown>) =>
        call(manager, 'createItem', {
          companyId,
          requestId: randomUUID(),
          item: {
            categoryId: null,
            supplierId: null,
            locationId: null,
            unit: { label: 'each' },
            precision: 0,
            minQuantity: null,
            custom: {},
            ...fields,
          },
        });
      const ink = await item({ name: 'Black ink', sku: 'CC-INK', quantity: 12, unitCost: 1250 });
      if (ink.status !== 200) return responseDetail(ink);
      const foil = await item({ name: '=Gold foil', quantity: 3 });
      if (foil.status !== 200) return responseDetail(foil);
      const adjusted = await call(manager, 'adjustStock', {
        companyId,
        itemId: ink.body.result?.['id'],
        requestId: randomUUID(),
        mode: 'delta',
        delta: -2,
        note: 'Cloud check job',
      });
      return adjusted.status === 200 || responseDetail(adjusted);
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    await check(CHECKS.exportItems, async () => {
      const res = await exportAs(manager, 'none');
      if (res.status !== 200) return responseDetail(res);
      const file = fileOf(res.body.result);
      if (file === null) return fixedDetail('unexpected-result');
      const rows = (await readImportSheet(file, { kind: 'xlsx', caps: CAPS })).rows.map(
        (r) => r.cells,
      );
      if (rows.length !== 3) return countDetail('items', Math.max(rows.length - 1, 0));
      const [, foil, ink] = rows;
      const right =
        foil?.[0] === '=Gold foil' &&
        foil[2] === 3 &&
        ink?.[0] === 'Black ink' &&
        ink[1] === 'CC-INK' &&
        ink[2] === 10 &&
        ink[6] === 12.5;
      if (!right) return fixedDetail('wrong-results');
      const audited = await exportsAudited();
      return audited === 1 || countDetail('auditEntries', audited);
    });
    await check(CHECKS.exportHistory, async () => {
      const res = await exportAs(manager, '30d');
      if (res.status !== 200) return responseDetail(res);
      const file = fileOf(res.body.result);
      if (file === null) return fixedDetail('unexpected-result');
      const history = (
        await readImportSheet(file, { kind: 'xlsx', caps: CAPS, sheetName: 'Stock history' })
      ).rows.map((r) => r.cells);
      // The header, two starting quantities and the change.
      if (history.length !== 4) return countDetail('movements', Math.max(history.length - 1, 0));
      return history.some((r) => r[8] === 'Cloud check job') || fixedDetail('note-missing');
    });
    await check(CHECKS.employee, async () => {
      const before = await exportsAudited();
      const res = await exportAs(employee, 'all');
      if (res.body.error?.message !== 'PERMISSION_DENIED') return responseDetail(res);
      const after = await exportsAudited();
      return after === before || countDetail('auditEntries', after);
    });
    await check(CHECKS.exportLargest, async () => {
      step = 'export-largest';
      const items = jobCompanyCollection(companyId as CompanyId, 'items');
      const at = Timestamp.now();
      for (let start = 0; start < LARGE_ITEMS; start += 400) {
        const batch = db.batch();
        for (let i = start; i < Math.min(start + 400, LARGE_ITEMS); i += 1) {
          const name = `Cloud check bulk ${String(i).padStart(5, '0')}`;
          batch.set(
            items.doc(),
            itemDocSchema.parse({
              name,
              nameLower: nameKey(name),
              description: randomBytes(LARGE_TEXT).toString('base64').slice(0, LARGE_TEXT),
              categoryId: null,
              supplierId: null,
              locationId: null,
              custom: {},
              unit: 'each',
              precision: 0,
              quantity: 1,
              minQuantity: null,
              lowStock: false,
              status: 'active',
              procurement: { state: 'none' },
              createdAt: at,
              createdBy: manager.uid,
              createdByName: manager.name,
              updatedAt: at,
              updatedBy: manager.uid,
              version: 1,
            }),
          );
        }
        await batch.commit();
      }
      const res = await exportAs(manager, 'none');
      if (res.status !== 200) return responseDetail(res);
      const file = fileOf(res.body.result);
      if (file === null || file.length < LARGE_MIN_BYTES) return fixedDetail('unexpected-result');
      const read = await readImportSheet(file, { kind: 'xlsx', caps: CAPS });
      const rows = read.rows.length - 1;
      return rows === LARGE_ITEMS + 2 || countDetail('items', rows);
    });
  } finally {
    let cleaned = true;
    let cleanupFailure: string | undefined;
    try {
      if (companyId !== undefined) await db.recursiveDelete(companyRef());
    } catch (error) {
      cleaned = false;
      cleanupFailure ??= exceptionDetail('cleanup', error);
    }
    for (const who of [manager, employee]) {
      if (who.uid === undefined) continue;
      try {
        await db.recursiveDelete(db.collection('users').doc(who.uid));
        await auth.deleteUser(who.uid);
      } catch (error) {
        cleaned = false;
        cleanupFailure ??= exceptionDetail('cleanup', error);
      }
    }
    report(
      'cleanup: test company and both accounts deleted',
      cleaned,
      cleanupFailure ?? fixedDetail('unexpected-result'),
    );
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
  }
}

main().catch((error: unknown) => {
  // A refusal explains itself; anything else is reported without its message.
  say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));
  process.exitCode = 1;
});
