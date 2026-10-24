#!/usr/bin/env node
// Cloud check for Phase 2 slice 3 (D-067): CLOUD_DEV_RUNBOOK §9 step 5, automated.
//
//   node scripts/cloud-check-members.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials, real ID
// tokens and a real App Check token. It creates two throwaway accounts and one company, runs the
// checks, and deletes all three again, even when a check fails.
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the web app (runbook §9).
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the public web config, as in
//   apps/web/.env.cloud.local (source that file).
// - The password for the two throwaway accounts, typed at a hidden prompt (twice).
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line per check, a progress note while
// it waits for the recent-sign-in window, and nothing else. A detail comes only from the closed
// allowlist in scripts/lib/check-detail.mjs: a callable error code, a named count (e.g.
// `managers=0`) or a fixed label. It never prints a token, a password, the debug token, an ID,
// the invite token or link, or any message text. Exit code 0 only when every check passed.
//
// Left behind on purpose: the trial claims of the two accounts (keyed hashes, no PII; D-057) and
// their rate-limit counters (deleted by the TTL policy, D-066).
import { createHash, randomUUID } from 'node:crypto';

import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from './lib/check-detail.mjs';

const PROJECT = 'pilotbin-dev';
const REGION = 'northamerica-northeast2';
const FUNCTIONS = `https://${REGION}-${PROJECT}.cloudfunctions.net`;
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const ROUNDS = 5;
/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
const CHECKS = {
  setup: 'setup: App Check token, two accounts, sign-in',
  usage: 'new company gets meta/usage',
  accept: 'invite, then accept',
  repeat: 'repeat accept returns joined: false',
  audit: 'audit entries for the invite hold only inviteId and role',
  demotions: `${String(ROUNDS)} rounds of parallel demotions each leave exactly one manager`,
  recent: 'removeMember after the recent-sign-in window returns RECENT_SIGN_IN_REQUIRED',
  token: 'the invite token appears nowhere in Firestore or the logs',
};
const MIN_PASSWORD = 10;

/** Variables that would point the Admin SDK at an emulator or another project. */
const FOREIGN_TARGETS = [
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FUNCTIONS_EMULATOR',
];

class Refusal extends Error {}

/** The only output function: fixed text, never data from a request, response or secret. */
function say(line) {
  console.log(line);
}

/**
 * Every guard, before any network call (tests/integration/cloud-check-guards.test.ts runs the
 * script as a child process). Messages name the problem, never a value.
 */
function guard(argv, env, tty) {
  if (argv.length !== 2 || argv[0] !== '--project') {
    throw new Refusal('Usage: node scripts/cloud-check-members.mjs --project pilotbin-dev');
  }
  if (argv[1] !== PROJECT) throw new Refusal(`Refusing: this check only runs against ${PROJECT}.`);
  for (const name of FOREIGN_TARGETS) {
    if (env[name]) throw new Refusal(`Refusing: ${name} is set; unset it (emulator variables).`);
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
  if (appId === null) {
    throw new Refusal('Refusing: NEXT_PUBLIC_FIREBASE_APP_ID is missing or not a web app ID.');
  }
  if (!tty) {
    throw new Refusal('Refusing: run this in an interactive terminal (passwords are prompted).');
  }
  return { debugToken, apiKey, appId: appId[0], projectNumber: appId[1] };
}

/** Reads a line without echoing it. */
function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (error) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish();
        if (ch === '\u0003') return finish(new Refusal('Cancelled.'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';

async function main() {
  const cfg = guard(
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  const password = await promptHidden(
    `Password for the two throwaway accounts (at least ${String(MIN_PASSWORD)} characters): `,
  );
  if ((await promptHidden('Repeat it: ')) !== password) throw new Refusal('The passwords differ.');
  if (password.length < MIN_PASSWORD) {
    throw new Refusal(`Use at least ${String(MIN_PASSWORD)} characters (the password policy).`);
  }

  const app = initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const auth = getAuth(app);
  const db = getFirestore(app);
  const runId = randomUUID().slice(0, 8);
  const users = {
    a: { email: `cloud-check-${runId}-a@example.com`, uid: undefined, idToken: undefined },
    b: { email: `cloud-check-${runId}-b@example.com`, uid: undefined, idToken: undefined },
  };
  let companyId;
  let invite;
  let appCheck;
  const startedAt = new Date();
  const outcomes = [];

  const report = (name, ok, detail) => {
    outcomes.push(ok);
    say(ok ? `PASS ${name}` : failLine(name, detail));
  };
  /**
   * Runs one check. It returns true, or a detail from scripts/lib/check-detail.mjs (a callable
   * error code, a named count, a fixed label). An exception is reported as `exception`; its
   * message is never printed.
   */
  const check = async (name, run) => {
    let result;
    step = stepOf(Object.keys(CHECKS).find((key) => CHECKS[key] === name));
    try {
      result = await run();
    } catch (error) {
      result = exceptionDetail(step, error);
    }
    const ok = result === true;
    report(name, ok, typeof result === 'string' ? result : fixedDetail('unexpected-result'));
    return ok;
  };
  const notRun = fixedDetail('not-run');

  const signIn = async (user) => {
    const res = await postJson(`${IDENTITY}/accounts:signInWithPassword?key=${cfg.apiKey}`, {
      email: user.email,
      password,
      returnSecureToken: true,
    });
    if (res.status !== 200 || typeof res.body.idToken !== 'string') throw new Error('sign-in');
    user.idToken = res.body.idToken;
  };
  const call = (name, user, data) =>
    postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { Authorization: `Bearer ${user.idToken}`, 'X-Firebase-AppCheck': appCheck },
    );
  const managers = async () =>
    (await db.collection(`companies/${companyId}/members`).get()).docs
      .filter((d) => d.get('status') === 'active' && d.get('role') === 'manager')
      .map((d) => d.id);

  try {
    const setupOk = await check(CHECKS.setup, async () => {
      step = 'token-exchange';
      const exchanged = await postJson(
        `https://firebaseappcheck.googleapis.com/v1/projects/${cfg.projectNumber}/apps/${cfg.appId}:exchangeDebugToken?key=${cfg.apiKey}`,
        { debugToken: cfg.debugToken },
      );
      if (exchanged.status !== 200 || typeof exchanged.body.token !== 'string') {
        return countDetail('httpStatus', exchanged.status);
      }
      appCheck = exchanged.body.token;
      for (const [key, user] of Object.entries(users)) {
        step = 'create-accounts';
        const created = await auth.createUser({
          email: user.email,
          password,
          emailVerified: true,
          displayName: `Cloud Check ${key.toUpperCase()}`,
        });
        user.uid = created.uid;
        step = 'sign-in';
        await signIn(user);
      }
      return true;
    });
    if (!setupOk) {
      for (const [key, name] of Object.entries(CHECKS)) {
        if (key !== 'setup') report(name, false, notRun);
      }
      return;
    }

    await check(CHECKS.usage, async () => {
      const res = await call('createCompany', users.a, {
        name: `Cloud check ${runId}`,
        timezone: 'America/Toronto',
        requestId: randomUUID(),
      });
      if (res.status !== 200) return responseDetail(res);
      companyId = res.body.result?.companyId;
      if (!/^[0-9a-f]{32}$/.test(companyId ?? '')) return fixedDetail('no-company-id');
      const usage = (await db.doc(`companies/${companyId}/meta/usage`).get()).data();
      const fresh =
        usage?.activeMemberCount === 1 &&
        usage.pendingInviteCount === 0 &&
        usage.itemCount === 0 &&
        usage.storageBytes === 0;
      return fresh || fixedDetail('usage-mismatch');
    });

    const accepted = await check(CHECKS.accept, async () => {
      if (companyId === undefined) return notRun;
      const res = await call('inviteMember', users.a, {
        companyId,
        email: users.b.email,
        role: 'manager',
      });
      if (res.status !== 200) return responseDetail(res);
      invite = { inviteId: res.body.result?.inviteId, token: res.body.result?.token };
      const joined = await call('acceptInvite', users.b, { companyId, ...invite });
      if (joined.status !== 200) return responseDetail(joined);
      if (joined.body.result?.joined !== true) return fixedDetail('joined-not-true');
      return joined.body.result?.role === 'manager' || fixedDetail('wrong-role');
    });

    await check(CHECKS.repeat, async () => {
      if (!accepted) return notRun;
      const again = await call('acceptInvite', users.b, { companyId, ...invite });
      if (again.status !== 200) return responseDetail(again);
      return again.body.result?.joined === false || fixedDetail('joined-not-false');
    });

    await check(CHECKS.audit, async () => {
      if (!accepted) return notRun;
      const entries = (await db.collection(`companies/${companyId}/auditLog`).get()).docs
        .map((d) => d.data())
        .filter((e) => String(e.action).startsWith('invite.'));
      const actions = entries.map((e) => e.action).sort();
      if (JSON.stringify(actions) !== JSON.stringify(['invite.accepted', 'invite.created'])) {
        return entries.length === 2
          ? fixedDetail('wrong-actions')
          : countDetail('auditEntries', entries.length);
      }
      const onlyIdAndRole = entries.every(
        (e) =>
          JSON.stringify(Object.keys(e.metadata ?? {}).sort()) ===
            JSON.stringify(['inviteId', 'role']) && e.metadata.inviteId === invite.inviteId,
      );
      return onlyIdAndRole || fixedDetail('metadata-keys');
    });

    await check(CHECKS.demotions, async () => {
      if (!accepted) return notRun;
      for (let round = 0; round < ROUNDS; round += 1) {
        // Fresh sign-ins: role changes need a sign-in within the recent-sign-in window (D-064).
        await signIn(users.a);
        await signIn(users.b);
        const [byA, byB] = await Promise.all([
          call('updateMemberRole', users.a, { companyId, uid: users.b.uid, role: 'employee' }),
          call('updateMemberRole', users.b, { companyId, uid: users.a.uid, role: 'employee' }),
        ]);
        const wins = [byA, byB].filter((r) => r.status === 200 && r.body.result?.changed === true);
        if (wins.length !== 1) return countDetail('wins', wins.length);
        const loser = byA === wins[0] ? byB : byA;
        const loserCode = loser.body.error?.message;
        if (loserCode !== 'PERMISSION_DENIED' && loserCode !== 'LAST_MANAGER') {
          return loser.status === 200 ? fixedDetail('loser-code') : responseDetail(loser);
        }
        const left = (await managers()).length;
        if (left !== 1) return countDetail('managers', left);
        // Reset: the winner promotes the other back.
        const [winner, other] = byA === wins[0] ? [users.a, users.b] : [users.b, users.a];
        const reset = await call('updateMemberRole', winner, {
          companyId,
          uid: other.uid,
          role: 'manager',
        });
        if (reset.status !== 200) return responseDetail(reset);
        const both = (await managers()).length;
        if (both !== 2) return countDetail('managers', both);
      }
      return true;
    });

    const minutes = (await db.doc('platformConfig/global').get()).get('recentSignInMinutes') ?? 5;
    say(`… waiting ${String(minutes + 1)} minutes for the recent-sign-in window to pass`);
    // Sign in once more so both tokens carry the same, soon-to-be-stale auth_time.
    await signIn(users.a);
    await sleep((minutes * 60 + 60) * 1000);

    await check(CHECKS.recent, async () => {
      if (!accepted) return notRun;
      const res = await call('removeMember', users.a, { companyId, uid: users.b.uid });
      if (res.body.error?.message !== 'RECENT_SIGN_IN_REQUIRED') return responseDetail(res);
      const member = (await db.doc(`companies/${companyId}/members/${users.b.uid}`).get()).data();
      return member?.status === 'active' || fixedDetail('member-not-active');
    });

    await check(CHECKS.token, async () => {
      if (!accepted || typeof invite.token !== 'string') return notRun;
      const token = invite.token;
      // Firestore: every document of the company and of both users, subcollections included.
      const roots = [
        db.doc(`companies/${companyId}`),
        db.doc(`users/${users.a.uid}`),
        db.doc(`users/${users.b.uid}`),
      ];
      const seen = [];
      const walk = async (ref) => {
        const snap = await ref.get();
        if (snap.exists) seen.push(JSON.stringify(snap.data()));
        for (const sub of await ref.listCollections()) {
          for (const child of await sub.listDocuments()) await walk(child);
        }
      };
      for (const root of roots) await walk(root);
      const stored = (await db.doc(`companies/${companyId}/invites/${invite.inviteId}`).get()).get(
        'tokenHash',
      );
      if (stored !== sha256(token)) return fixedDetail('hash-mismatch');
      if (seen.length === 0) return countDetail('documents', 0);
      if (seen.some((text) => text.includes(token))) return fixedDetail('token-in-firestore');

      // Logs: every Cloud Functions / Cloud Run entry since the run started.
      const { access_token: accessToken } = await applicationDefault().getAccessToken();
      let pageToken;
      let entries = 0;
      do {
        const res = await postJson(
          'https://logging.googleapis.com/v2/entries:list',
          {
            resourceNames: [`projects/${PROJECT}`],
            filter: `timestamp >= "${startedAt.toISOString()}" AND (resource.type="cloud_run_revision" OR resource.type="cloud_function")`,
            pageSize: 1000,
            ...(pageToken ? { pageToken } : {}),
          },
          { Authorization: `Bearer ${accessToken}` },
        );
        if (res.status !== 200) return countDetail('httpStatus', res.status);
        for (const entry of res.body.entries ?? []) {
          entries += 1;
          if (JSON.stringify(entry).includes(token)) return fixedDetail('token-in-logs');
        }
        pageToken = res.body.nextPageToken;
      } while (pageToken);
      // No entries at all would prove nothing: the functions log every call.
      return entries > 0 || countDetail('logEntries', 0);
    });
  } finally {
    let cleaned = true;
    let cleanupFailure;
    try {
      if (companyId !== undefined) await db.recursiveDelete(db.doc(`companies/${companyId}`));
    } catch (error) {
      cleaned = false;
      cleanupFailure ??= exceptionDetail('cleanup', error);
    }
    for (const user of Object.values(users)) {
      if (user.uid === undefined) continue;
      try {
        await db.recursiveDelete(db.doc(`users/${user.uid}`));
        await auth.deleteUser(user.uid);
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

main().catch((error) => {
  // A refusal explains itself; anything else is reported without its message.
  say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));
  process.exitCode = 1;
});
