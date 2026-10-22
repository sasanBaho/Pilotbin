#!/usr/bin/env node
// Cloud check for Phase 2 task 7 (D-069): CLOUD_DEV_RUNBOOK §11, automated.
//
//   node scripts/operator/dist/cloud-check-trials.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, a real ID
// token and a real App Check token. It creates one throwaway account and one company, ends that
// company's trial with the Admin SDK, forces the sweepTrials job twice, then runs extend-trial,
// suspend-company and unsuspend-company on that company only, and deletes everything it made
// (the company, the account, and its operatorAuditLog entries), even when a check fails.
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the public web config, as in
//   apps/web/.env.cloud.local (source that file).
// - The password for the throwaway account, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line per check, progress notes while
// it waits, and nothing else. Details come only from scripts/lib/check-detail.mjs. The operator
// commands' own output (company name, operator email) is not printed. Exit 0 only when every
// check passed. The sweep also ends any other overdue trial on pilotbin-dev: that is its job.
import { randomUUID } from 'node:crypto';

import {
  FUNCTIONS_REGION,
  systemClock,
  trialExpiredEventId,
  type CompanyId,
} from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';

import {
  countDetail,
  failLine,
  fixedDetail,
  responseDetail,
} from '../../../scripts/lib/check-detail.mjs';
import { jobCompanyDoc } from '../core/repo';
import { runOperator } from './cli';
import { Refusal } from './guards';
import { adcEmail } from './identity';
import { dateInZone, endOfDayMs } from './plans';
import {
  endingRun,
  isTransient,
  MIN_POLL_MS,
  observe,
  quietRunAfter,
  type ObserveDeps,
} from './sweep-runs';

const PROJECT = 'pilotbin-dev';
const REGION = FUNCTIONS_REGION;
const FUNCTIONS = `https://${REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const JOB = `projects/${PROJECT}/locations/${REGION}/jobs/firebase-schedule-sweepTrials-${REGION}`;
const WAIT_MS = 4 * 60 * 1000;
const POLL_MS = 5000;
/** Log lines can take a minute or more to become readable; reads also back off on quota. */
const LOG_WAIT_MS = 6 * 60 * 1000;
const MIN_PASSWORD = 10;

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: App Check token, one account, a company',
  readOnly: 'an ended trial is refused writes before any sweep (the resolver decides)',
  sweep: 'sweepTrials ends the trial: status, hint, one system audit entry, one event',
  again: 'a second sweepTrials run changes nothing',
  extend: 'extend-trial: trialing again, hint full, writes allowed',
  extendAgain: 'extend-trial with the same date changes nothing',
  suspend: 'suspend-company blocks the company; unsuspend-company restores the trial',
  audit:
    'operatorAuditLog holds who and why; the company audit log and subscription never hold the reason',
} as const;

/** Variables that would point the Admin SDK at an emulator. */
const FOREIGN_TARGETS = [
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FUNCTIONS_EMULATOR',
];

export interface CheckConfig {
  debugToken: string;
  apiKey: string;
  appId: string;
  projectNumber: string;
}

/** Every guard, before any network call. Messages name the problem, never a value. */
export function guard(argv: readonly string[], env: NodeJS.ProcessEnv, tty: boolean): CheckConfig {
  if (argv.length !== 2 || argv[0] !== '--project') {
    throw new Refusal(
      'Usage: node scripts/operator/dist/cloud-check-trials.mjs --project pilotbin-dev',
    );
  }
  if (argv[1] !== PROJECT) throw new Refusal(`Refusing: this check only runs against ${PROJECT}.`);
  for (const name of FOREIGN_TARGETS) {
    if (env[name]) throw new Refusal(`Refusing: ${name} is set; unset it (emulator variables).`);
  }
  if (env['GOOGLE_APPLICATION_CREDENTIALS']) {
    throw new Refusal('Refusing: GOOGLE_APPLICATION_CREDENTIALS is set; use ADC, not a key file.');
  }
  for (const name of [
    'GCLOUD_PROJECT',
    'GOOGLE_CLOUD_PROJECT',
    'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
  ]) {
    if (env[name] && env[name] !== PROJECT) {
      throw new Refusal(`Refusing: ${name} names a project other than ${PROJECT}.`);
    }
  }
  const debugToken = env['APP_CHECK_DEBUG_TOKEN'] ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(debugToken)) {
    throw new Refusal('Refusing: APP_CHECK_DEBUG_TOKEN is missing or not a debug token (a UUID).');
  }
  const apiKey = env['NEXT_PUBLIC_FIREBASE_API_KEY'] ?? '';
  if (!/^AIza[0-9A-Za-z_-]{35}$/.test(apiKey)) {
    throw new Refusal('Refusing: NEXT_PUBLIC_FIREBASE_API_KEY is missing or malformed.');
  }
  const appId = /^1:(\d+):web:[0-9a-f]+$/.exec(env['NEXT_PUBLIC_FIREBASE_APP_ID'] ?? '');
  if (appId === null || appId[1] === undefined) {
    throw new Refusal('Refusing: NEXT_PUBLIC_FIREBASE_APP_ID is missing or not a web app ID.');
  }
  if (!tty) {
    throw new Refusal('Refusing: run this in an interactive terminal (the password is prompted).');
  }
  return { debugToken, apiKey, appId: appId[0], projectNumber: appId[1] };
}

/** Reads a line without echoing it. */
function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (error?: Error) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          finish();
          return;
        }
        if (ch === '\u0003') {
          finish(new Refusal('Cancelled.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

interface Response {
  status: number;
  body: { result?: Record<string, unknown>; error?: { message?: string }; [key: string]: unknown };
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Response['body'] };
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const say = (line: string) => {
  process.stdout.write(`${line}\n`);
};

async function main(): Promise<void> {
  const cfg = guard(
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  const password = await promptHidden(
    `Password for the throwaway account (at least ${String(MIN_PASSWORD)} characters): `,
  );
  if ((await promptHidden('Repeat it: ')) !== password) throw new Refusal('The passwords differ.');
  if (password.length < MIN_PASSWORD) {
    throw new Refusal(`Use at least ${String(MIN_PASSWORD)} characters (the password policy).`);
  }

  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth();
  const db: Firestore = getFirestore();
  const runId = randomUUID().slice(0, 8);
  const reason = `cloud check ${runId}`;
  const user: { email: string; uid?: string; idToken?: string } = {
    email: `cloud-check-${runId}-trials@example.com`,
  };
  let companyId: CompanyId | undefined;
  /** When sweepTrials ended the test company's trial (set by the sweep check). */
  let flippedAtMs: number | undefined;
  let appCheck = '';
  const outcomes: boolean[] = [];

  const report = (name: string, ok: boolean, detail: string) => {
    outcomes.push(ok);
    say(ok ? `PASS ${name}` : failLine(name, detail));
  };
  const check = async (name: string, run: () => Promise<true | string>): Promise<boolean> => {
    let result: true | string;
    try {
      result = await run();
    } catch {
      result = fixedDetail('exception');
    }
    report(name, result === true, typeof result === 'string' ? result : '');
    return result === true;
  };
  const notRun = fixedDetail('not-run');

  const call = (name: string, data: unknown) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { Authorization: `Bearer ${user.idToken ?? ''}`, 'X-Firebase-AppCheck': appCheck },
    );
  const google = async (url: string, body: unknown) => {
    const { access_token: token } = await applicationDefault().getAccessToken();
    return postJson(url, body, { Authorization: `Bearer ${token}` });
  };
  const companyRef = () => jobCompanyDoc(companyId as CompanyId);
  const subRef = () => companyRef().collection('billing').doc('subscription');
  const auditOf = async (actorType: string) =>
    (await companyRef().collection('auditLog').where('actorType', '==', actorType).get()).docs.map(
      (d) => d.data(),
    );
  const operatorEntries = async () =>
    (await db.collection('operatorAuditLog').where('companyId', '==', companyId).get()).docs;
  const trySettingsWrite = async () => {
    const version = (await companyRef().get()).get('version') as number;
    return call('updateCompanySettings', {
      companyId,
      expectedVersion: version,
      changes: {
        allowNegativeStock: !((await companyRef().get()).get(
          'settings.allowNegativeStock',
        ) as boolean),
      },
    });
  };
  /** Forces one run. A quota or transient error is retried with backoff, not a verdict. */
  const runSweep = async () => {
    for (let attempt = 0, wait = MIN_POLL_MS; attempt < 4; attempt += 1, wait *= 2) {
      const res = await google(`https://cloudscheduler.googleapis.com/v1/${JOB}:run`, {});
      if (res.status === 200) return true;
      if (!isTransient(res.status)) return false;
      await sleep(wait);
    }
    return false;
  };
  /** This job's run lines logged at or after `sinceMs`, oldest first (D-069, sweep-runs.ts). */
  const runLogsSince =
    (sinceMs: number): ObserveDeps['list'] =>
    async () => {
      const res = await google('https://logging.googleapis.com/v2/entries:list', {
        resourceNames: [`projects/${PROJECT}`],
        filter: `resource.type="cloud_run_revision" AND resource.labels.service_name="sweeptrials" AND jsonPayload.job="sweepTrials" AND timestamp>="${new Date(sinceMs).toISOString()}"`,
        orderBy: 'timestamp asc',
        pageSize: 50,
      });
      return { status: res.status, entries: res.body['entries'] };
    };
  /** Runs an operator command on this check's own company; its output is not printed. */
  const operator = (args: string[]) =>
    runOperator(
      [...args, '--project', PROJECT, '--company', companyId ?? '', '--reason', reason, '--apply'],
      {
        env: process.env,
        isTty: true,
        print: () => undefined,
        prompt: () => Promise.resolve((companyId ?? '').slice(-6)),
        clock: systemClock,
        connect: () => undefined,
        identity: () => adcEmail(),
      },
    );

  try {
    const setupOk = await check(CHECKS.setup, async () => {
      const exchanged = await postJson(
        `https://firebaseappcheck.googleapis.com/v1/projects/${cfg.projectNumber}/apps/${cfg.appId}:exchangeDebugToken?key=${cfg.apiKey}`,
        { debugToken: cfg.debugToken },
      );
      if (exchanged.status !== 200 || typeof exchanged.body['token'] !== 'string') {
        return countDetail('httpStatus', exchanged.status);
      }
      appCheck = exchanged.body['token'];
      const created = await auth.createUser({
        email: user.email,
        password,
        emailVerified: true,
        displayName: 'Cloud Check Trials',
      });
      user.uid = created.uid;
      const signedIn = await postJson(`${IDENTITY}/accounts:signInWithPassword?key=${cfg.apiKey}`, {
        email: user.email,
        password,
        returnSecureToken: true,
      });
      if (signedIn.status !== 200 || typeof signedIn.body['idToken'] !== 'string') {
        return countDetail('httpStatus', signedIn.status);
      }
      user.idToken = signedIn.body['idToken'];
      const res = await call('createCompany', {
        name: `Cloud check ${runId}`,
        timezone: 'America/Toronto',
        requestId: randomUUID(),
      });
      if (res.status !== 200) return responseDetail(res);
      const id = res.body.result?.['companyId'];
      if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) return fixedDetail('no-company-id');
      companyId = id;
      return true;
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS))
        if (key !== 'setup') report(name, false, notRun);
      return;
    }

    // End this company's trial two minutes ago, as time passing would.
    const endedAt = Date.now() - 2 * 60 * 1000;
    const sub = (await subRef().get()).data() ?? {};
    await subRef().update({
      trialEndsAt: Timestamp.fromMillis(endedAt),
      updatedAt: Timestamp.now(),
      version: (sub['version'] as number) + 1,
    });
    const endedAtMs = Timestamp.fromMillis(endedAt).toMillis();

    await check(CHECKS.readOnly, async () => {
      const res = await trySettingsWrite();
      if (res.status === 200) return fixedDetail('writes-allowed');
      return res.body.error?.message === 'ENTITLEMENT_READ_ONLY' || responseDetail(res);
    });

    const swept = await check(CHECKS.sweep, async () => {
      if (!(await runSweep())) return fixedDetail('scheduler-run');
      say('… waiting for sweepTrials');
      const deadline = Date.now() + WAIT_MS;
      while ((await subRef().get()).get('status') !== 'trial_expired') {
        if (Date.now() > deadline) return fixedDetail('not-expired');
        await sleep(POLL_MS);
      }
      // When the run ended it (the run's own clock, written in the same transaction).
      flippedAtMs = ((await subRef().get()).get('updatedAt') as Timestamp).toMillis();
      if ((await companyRef().get()).get('accessMode') !== 'read_only') {
        return fixedDetail('hint-mismatch');
      }
      const system = await auditOf('system');
      if (system.length !== 1) return countDetail('auditEntries', system.length);
      const [entry] = system;
      if (entry?.['action'] !== 'billing.trial_expired' || entry['actorName'] !== 'Pilotbin') {
        return fixedDetail('wrong-audit');
      }
      const events = (await companyRef().collection('events').get()).docs;
      if (events.length !== 1) return countDetail('events', events.length);
      const event = events[0];
      return (
        (event?.id === trialExpiredEventId(endedAtMs) &&
          event.get('type') === 'trial.expired' &&
          event.get('processing') === 'pending') ||
        fixedDetail('wrong-event')
      );
    });

    await check(CHECKS.again, async () => {
      if (!swept || flippedAtMs === undefined) return notRun;
      const flippedAt = flippedAtMs;
      const deps: ObserveDeps = { list: runLogsSince(flippedAt), now: Date.now, sleep };
      // 1. The run that ended the trial, by its own log line: the earliest at or after the
      //    moment the trial ended that reports an expiry. Only then is a second run forced, so
      //    the two can't overlap (one instance, concurrency 1).
      say('… waiting for the ending run to log');
      const ending = await observe(
        deps,
        (runs) => endingRun(runs, flippedAt),
        Date.now() + LOG_WAIT_MS,
      );
      if (ending.kind === 'error') return countDetail('httpStatus', ending.status);
      if (ending.kind === 'timeout') {
        return fixedDetail(ending.throttled ? 'logs-throttled' : 'no-ending-run-log');
      }
      const versionBefore = (await subRef().get()).get('version') as number;

      // 2. A later run that ended nothing and failed nothing. Forced once; forced again (at most
      //    twice more, a minute apart) if no such run appears, e.g. because a forced run met
      //    the hourly one and was turned away, or a later run ended someone else's trial.
      say('… forcing a second run and waiting for it to log');
      if (!(await runSweep())) return fixedDetail('scheduler-run');
      let forced = 1;
      let lastForcedAt = Date.now();
      const quiet = await observe(
        deps,
        (runs) => quietRunAfter(runs, ending.run),
        Date.now() + LOG_WAIT_MS,
        async () => {
          if (forced < 3 && Date.now() - lastForcedAt >= 60_000 && (await runSweep())) {
            forced += 1;
            lastForcedAt = Date.now();
          }
        },
      );
      if (quiet.kind === 'error') return countDetail('httpStatus', quiet.status);
      if (quiet.kind === 'timeout') {
        return fixedDetail(quiet.throttled ? 'logs-throttled' : 'no-quiet-run-log');
      }

      // 3. And this company is exactly as the ending run left it.
      const unchanged =
        (await subRef().get()).get('version') === versionBefore &&
        (await auditOf('system')).length === 1 &&
        (await companyRef().collection('events').get()).size === 1;
      return unchanged || fixedDetail('changed-on-second-run');
    });

    const until = dateInZone(Date.now(), 'America/Toronto', 10);
    const extended = await check(CHECKS.extend, async () => {
      if ((await operator(['extend-trial', '--until', until])) !== 0) {
        return fixedDetail('operator-refused');
      }
      const now = (await subRef().get()).data() ?? {};
      const endsAt = (now['trialEndsAt'] as Timestamp | undefined)?.toMillis();
      if (now['status'] !== 'trialing' || endsAt !== endOfDayMs(until, 'America/Toronto')) {
        return fixedDetail('not-extended');
      }
      if ((await companyRef().get()).get('accessMode') !== 'full')
        return fixedDetail('hint-mismatch');
      const res = await trySettingsWrite();
      return res.status === 200 || fixedDetail('writes-refused');
    });

    await check(CHECKS.extendAgain, async () => {
      if (!extended) return notRun;
      const versionBefore = (await subRef().get()).get('version') as number;
      if ((await operator(['extend-trial', '--until', until])) !== 0) {
        return fixedDetail('operator-refused');
      }
      return (await subRef().get()).get('version') === versionBefore || fixedDetail('not-noop');
    });

    await check(CHECKS.suspend, async () => {
      if ((await operator(['suspend-company'])) !== 0) return fixedDetail('operator-refused');
      const suspended = (await subRef().get()).data() ?? {};
      if (suspended['status'] !== 'suspended' || suspended['suspendedFromStatus'] !== 'trialing') {
        return fixedDetail('not-suspended');
      }
      const blocked = await call('getEntitlement', { companyId });
      if (blocked.body.error?.message !== 'ENTITLEMENT_BLOCKED') return fixedDetail('not-blocked');
      if ((await operator(['unsuspend-company'])) !== 0) return fixedDetail('operator-refused');
      const restored = (await subRef().get()).data() ?? {};
      if (
        restored['status'] !== 'trialing' ||
        'suspendedFromStatus' in restored ||
        'suspendedAt' in restored
      ) {
        return fixedDetail('not-restored');
      }
      const entitlement = await call('getEntitlement', { companyId });
      return (
        (entitlement.status === 200 && entitlement.body.result?.['accessMode'] === 'full') ||
        fixedDetail('not-restored')
      );
    });

    await check(CHECKS.audit, async () => {
      const entries = (await operatorEntries()).map((d) => d.data());
      if (entries.length !== 3) return countDetail('operatorEntries', entries.length);
      const actions = entries.map((e) => String(e['action'])).sort();
      const expected = ['operator.suspended', 'operator.trial_extended', 'operator.unsuspended'];
      const whoAndWhy = entries.every(
        (e) =>
          e['reason'] === reason &&
          typeof e['operatorEmail'] === 'string' &&
          /^[^@\s]+@[^@\s]+$/.test(e['operatorEmail']),
      );
      if (JSON.stringify(actions) !== JSON.stringify(expected) || !whoAndWhy) {
        return fixedDetail('operator-entry');
      }
      const mirrored = await auditOf('operator');
      if (mirrored.length !== 3) return countDetail('auditEntries', mirrored.length);
      const visible = JSON.stringify([mirrored, (await subRef().get()).data()]);
      const leaked =
        visible.includes(reason) ||
        entries.some((e) => visible.includes(String(e['operatorEmail'])));
      return !leaked || fixedDetail('reason-leaked');
    });
  } finally {
    let cleaned = true;
    try {
      if (companyId !== undefined) {
        for (const doc of await operatorEntries()) await doc.ref.delete();
        await db.recursiveDelete(companyRef());
      }
    } catch {
      cleaned = false;
    }
    if (user.uid !== undefined) {
      try {
        await db.recursiveDelete(db.collection('users').doc(user.uid));
        await auth.deleteUser(user.uid);
      } catch {
        cleaned = false;
      }
    }
    report(
      'cleanup: test company, its operator entries and the account deleted',
      cleaned,
      fixedDetail('exception'),
    );
    process.exitCode = outcomes.every(Boolean) ? 0 : 1;
  }
}

main().catch((error: unknown) => {
  // A refusal explains itself; anything else is reported without its message.
  say(error instanceof Refusal ? error.message : failLine('setup', fixedDetail('exception')));
  process.exitCode = 1;
});
