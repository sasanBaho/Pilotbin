#!/usr/bin/env node
// Cloud check for deactivating and reactivating a company (D-120): CLOUD_DEV_RUNBOOK §40.
//
//   node scripts/operator/dist/cloud-check-lifecycle.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates two throwaway accounts (a manager and an
// employee, who joins through a real invite) and one company, deactivates and reactivates that
// company only, and deletes everything it made, even when a check fails.
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the public web config, as in
//   apps/web/.env.cloud.local (source that file).
// - The password for the two throwaway accounts, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line for the setup, each of the six
// checks and the cleanup, and nothing else. Details come only from scripts/lib/check-detail.mjs.
// Exit 0 only when every line passed.
import { randomUUID } from 'node:crypto';

import { FUNCTIONS_REGION, type CompanyId } from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from '../../../scripts/lib/check-detail.mjs';
import { jobCompanyDoc } from '../core/repo';
import {
  askPassword,
  CHECK_PROJECT,
  guard,
  postJson,
  say,
  type Response,
} from './cloud-check-common';
import { Refusal } from './guards';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, a manager and an employee (by invite), a company',
  deactivate:
    'deactivate: changed, one audit entry and one event, both members’ list entries deactivated',
  readOnly: 'read-only for both members, for the reason "deactivated"',
  writes: 'a write is refused with ENTITLEMENT_READ_ONLY; reading the company still works',
  repeat: 'deactivating again changes nothing',
  reactivate: 'reactivate: full again, both list entries active, one more audit entry',
  employee: 'an employee may not deactivate (PERMISSION_DENIED); the company stays active',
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
    'cloud-check-lifecycle',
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
    email: `cloud-check-${runId}-lifecycle-m@example.com`,
    name: 'Cloud Check Manager',
  };
  const employee: Account = {
    email: `cloud-check-${runId}-lifecycle-e@example.com`,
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
  const auditActions = async () =>
    (await companyRef().collection('auditLog').get()).docs
      .map((d) => String(d.get('action')))
      .filter((action) => action.startsWith('company.') && action !== 'company.created');
  const eventTypes = async () =>
    (await companyRef().collection('events').get()).docs.map((d) => String(d.get('type')));
  const listEntries = async () =>
    Promise.all(
      [manager, employee].map(
        async (who) =>
          (await db.doc(`users/${who.uid ?? ''}/memberships/${companyId ?? ''}`).get()).get(
            'companyStatus',
          ) as unknown,
      ),
    );
  /** The company document, read by a member over the REST API (Security Rules apply). */
  const readCompany = async (who: Account): Promise<Response> => {
    const res = await fetch(`${FIRESTORE}/${companyRef().path}`, {
      headers: { Authorization: `Bearer ${who.idToken ?? ''}`, 'X-Firebase-AppCheck': appCheck },
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Response['body'] };
  };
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
      return accepted.status === 200 || responseDetail(accepted);
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    const deactivated = await check(CHECKS.deactivate, async () => {
      const res = await call(manager, 'deactivateCompany', { companyId });
      if (res.status !== 200) return responseDetail(res);
      if (res.body.result?.['changed'] !== true) return fixedDetail('not-deactivated');
      const company = (await companyRef().get()).data() ?? {};
      if (company['status'] !== 'deactivated') return fixedDetail('not-deactivated');
      if (company['accessMode'] !== 'read_only') return fixedDetail('hint-mismatch');
      const audit = await auditActions();
      if (audit.length !== 1) return countDetail('auditEntries', audit.length);
      if (audit[0] !== 'company.deactivated') return fixedDetail('wrong-audit');
      const events = await eventTypes();
      if (events.length !== 1) return countDetail('events', events.length);
      if (events[0] !== 'company.deactivated') return fixedDetail('wrong-event');
      const entries = await listEntries();
      return entries.every((s) => s === 'deactivated') || fixedDetail('mirror-mismatch');
    });
    await check(CHECKS.readOnly, async () => {
      if (!deactivated) return notRun;
      for (const who of [manager, employee]) {
        const res = await call(who, 'getEntitlement', { companyId });
        if (res.status !== 200) return responseDetail(res);
        if (res.body.result?.['accessMode'] !== 'read_only') return fixedDetail('writes-allowed');
        if (res.body.result['readOnlyReason'] !== 'deactivated') {
          return fixedDetail('reason-mismatch');
        }
      }
      return true;
    });
    await check(CHECKS.writes, async () => {
      if (!deactivated) return notRun;
      const version = (await companyRef().get()).get('version') as number;
      const res = await call(manager, 'updateCompanySettings', {
        companyId,
        expectedVersion: version,
        changes: { allowNegativeStock: true },
      });
      if (res.status === 200) return fixedDetail('writes-allowed');
      if (res.body.error?.message !== 'ENTITLEMENT_READ_ONLY') return responseDetail(res);
      for (const who of [manager, employee]) {
        const read = await readCompany(who);
        if (read.status !== 200) return fixedDetail('reads-refused');
      }
      return true;
    });
    await check(CHECKS.repeat, async () => {
      if (!deactivated) return notRun;
      const version = (await companyRef().get()).get('version') as number;
      const res = await call(manager, 'deactivateCompany', { companyId });
      if (res.status !== 200) return responseDetail(res);
      const unchanged =
        res.body.result?.['changed'] === false &&
        (await companyRef().get()).get('version') === version &&
        (await auditActions()).length === 1;
      return unchanged || fixedDetail('not-noop');
    });
    const reactivated = await check(CHECKS.reactivate, async () => {
      if (!deactivated) return notRun;
      const res = await call(manager, 'reactivateCompany', { companyId });
      if (res.status !== 200) return responseDetail(res);
      const company = (await companyRef().get()).data() ?? {};
      const stillMarked = company['deactivation'] !== undefined;
      if (company['status'] !== 'active' || stillMarked) {
        return fixedDetail('not-reactivated');
      }
      const entitlement = await call(employee, 'getEntitlement', { companyId });
      if (entitlement.body.result?.['accessMode'] !== 'full') return fixedDetail('not-reactivated');
      const audit = await auditActions();
      if (audit.length !== 2) return countDetail('auditEntries', audit.length);
      if (!audit.includes('company.reactivated')) return fixedDetail('wrong-audit');
      const entries = await listEntries();
      return entries.every((s) => s === 'active') || fixedDetail('mirror-mismatch');
    });
    await check(CHECKS.employee, async () => {
      const res = await call(employee, 'deactivateCompany', { companyId });
      if (res.body.error?.message !== 'PERMISSION_DENIED') return responseDetail(res);
      if (!reactivated) return true;
      return (await companyRef().get()).get('status') === 'active' || fixedDetail('not-noop');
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
