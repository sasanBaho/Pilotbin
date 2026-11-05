#!/usr/bin/env node
// Cloud check for the marketing site's forms (docs/design/marketing-site.md §8): RELEASE_RUNBOOK
// §6.
//
//   node scripts/operator/dist/cloud-check-site-forms.mjs --project pilotbin-dev
//
// Runs only against pilotbin-dev, with the owner's Application Default Credentials and real App
// Check tokens for the SITE's web app (limited-use, one per call, as the page asks for them). It
// sends test submissions from cloudcheck+<run>@pilotbin.com addresses and deletes every entry and
// message it made, even when a check fails. Five of its sends count against this machine's per-IP
// limit (the waitlist entry, the same address again, the contact message, the token-reuse check's
// first send, the forged header): with the limit at 5, that is the whole hour (RELEASE_RUNBOOK §7.3).
//
// Input:
// - APP_CHECK_DEBUG_TOKEN: an App Check debug token registered for the site's web app.
// - NEXT_PUBLIC_FIREBASE_API_KEY, NEXT_PUBLIC_FIREBASE_APP_ID: the SITE's web config
//   (firebase/site-apps.json's appId, and its API key).
// - No password: the forms take no account. The terminal is still required (the guards').
//
// Output: one `PASS <check>` or `FAIL <check> (<detail>)` line for the setup, each check and the
// cleanup, and nothing else. Details come only from scripts/lib/check-detail.mjs.
// Exit 0 only when every line passed.
import { randomUUID } from 'node:crypto';

import { FUNCTIONS_REGION, SITE_CONSENT_TEXTS, SITE_CONTACT_RETENTION_MS } from '@pilotbin/shared';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore, type Firestore, type Timestamp } from 'firebase-admin/firestore';

import {
  countDetail,
  exceptionDetail,
  failLine,
  fixedDetail,
  responseDetail,
  stepOf,
} from '../../../scripts/lib/check-detail.mjs';
import { waitlistDocId } from '../features/site-forms/service/waitlist-id';
import { CHECK_PROJECT, guard, postJson, say, type Response } from './cloud-check-common';
import { Refusal } from './guards';

const PROJECT = CHECK_PROJECT;
const FUNCTIONS = `https://${FUNCTIONS_REGION}-${PROJECT}.cloudfunctions.net`;
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

/** The checks, in the order they run; each prints exactly one PASS or FAIL line. */
export const CHECKS = {
  setup: 'setup: the forms are switched on, and an App Check token for the site',
  waitlist: 'a waitlist entry is stored with the consent text of its version',
  again: 'the same address again: one entry, two submissions, the same answer',
  honeypot: 'a filled honeypot gets the same answer and nothing is stored',
  malformed: 'a malformed address is refused (INVALID_INPUT) and nothing is stored',
  contact: 'a contact message is stored with a deleteAt 12 months on',
  noAppCheck: 'without an App Check token, both forms are refused',
  tokenReuse: 'a limited-use token is accepted once: the second use is refused',
  forgedForwarded: 'a forged X-Forwarded-For counts on this address’s own counter',
  rules: 'a client cannot read either collection over the REST API',
} as const;

/**
 * Fixes printed under a FAIL line (fixed text). Every send but the no-App-Check one carries a fresh
 * valid token, so a 401 here means the functions could not consume it.
 */
const TOKEN_REFUSED_FIX =
  'fix: a valid App Check token was refused. The forms’ runtime service account needs roles/firebaseappcheck.tokenVerifier to consume limited-use tokens: RELEASE_RUNBOOK §7.0 step 5';
export const SITE_FORMS_FIXES = Object.freeze({
  'httpStatus=401': TOKEN_REFUSED_FIX,
  UNAUTHENTICATED: TOKEN_REFUSED_FIX,
});

/** Where the run is, for an exception's detail (`exception:<step>:<kind>`). */
let step = 'main';

async function main(): Promise<void> {
  const cfg = guard(
    'cloud-check-site-forms',
    process.argv.slice(2),
    process.env,
    process.stdin.isTTY && process.stdout.isTTY,
  );
  initializeApp({ projectId: PROJECT, credential: applicationDefault() });
  const db: Firestore = getFirestore();
  const runId = randomUUID().slice(0, 8);
  const address = (label: string) => `cloudcheck+${runId}-${label}@pilotbin.com`;
  const made = { waitlist: new Set<string>(), contactEmails: new Set<string>() };
  const outcomes: boolean[] = [];

  const report = (name: string, ok: boolean, detail: string) => {
    outcomes.push(ok);
    say(ok ? `PASS ${name}` : failLine(name, detail, SITE_FORMS_FIXES));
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

  /** A fresh limited-use token for the site's app, as the page gets one per submission. */
  const token = async (): Promise<string | undefined> => {
    const exchanged = await postJson(
      `https://firebaseappcheck.googleapis.com/v1/projects/${cfg.projectNumber}/apps/${cfg.appId}:exchangeDebugToken?key=${cfg.apiKey}`,
      { debugToken: cfg.debugToken, limitedUse: true },
    );
    const value = exchanged.body['token'];
    return exchanged.status === 200 && typeof value === 'string' ? value : undefined;
  };
  const send = async (
    name: 'joinWaitlist' | 'sendContactMessage',
    data: Record<string, string>,
    headers: Record<string, string> | 'no-app-check' = {},
  ): Promise<Response> => {
    if (headers === 'no-app-check') return postJson(`${FUNCTIONS}/${name}`, { data });
    const appCheck = await token();
    if (appCheck === undefined) throw new Refusal('The debug token exchange failed.');
    return postJson(
      `${FUNCTIONS}/${name}`,
      { data },
      { 'X-Firebase-AppCheck': appCheck, ...headers },
    );
  };
  const waitlistData = (email: string, extra: Record<string, string> = {}) => {
    made.waitlist.add(email);
    return {
      email,
      shopAnswer: 'Cloud check',
      consentVersion: 'waitlist-2026-11-1',
      companyWebsite: '',
      page: 'home',
      ...extra,
    };
  };
  const contactData = (email: string) => {
    made.contactEmails.add(email);
    return {
      name: 'Cloud Check',
      email,
      topic: 'Something else',
      message: 'Cloud check message.',
      consentVersion: 'contact-2026-11-1',
      companyWebsite: '',
      page: 'contact',
    };
  };
  const ok = (res: Response) => res.status === 200 && res.body.result?.['ok'] === true;
  const entry = (email: string) => db.doc(`siteWaitlist/${waitlistDocId(email)}`).get();
  const messages = (email: string) =>
    db.collection('siteContactMessages').where('email', '==', email).get();
  // By document ID (`{limit}:{subject}:{window}`), not `where('limit', ...)`: rateLimits' fields
  // are exempt from indexing (firestore.indexes.json), so a field filter fails FAILED_PRECONDITION.
  const ipCounters = async () =>
    (
      await db
        .collection('rateLimits')
        .where(FieldPath.documentId(), '>=', 'siteFormsPerHourPerIp:')
        .where(FieldPath.documentId(), '<', 'siteFormsPerHourPerIp;')
        .get()
    ).docs.map((d) => ({ id: d.id, count: Number(d.get('count')) }));

  try {
    const ready = await check(CHECKS.setup, async () => {
      step = 'setup';
      const config = (await db.doc('platformConfig/global').get()).data() ?? {};
      const flags = (config['featureFlags'] ?? {}) as Record<string, unknown>;
      if (flags['siteForms'] !== true) return fixedDetail('forms-off');
      step = 'token-exchange';
      return (await token()) === undefined ? fixedDetail('unexpected-result') : true;
    });

    const checks: Array<[string, () => Promise<true | string>]> = [
      [
        CHECKS.waitlist,
        async () => {
          const res = await send('joinWaitlist', waitlistData(address('w')));
          if (!ok(res)) return responseDetail(res);
          const doc = await entry(address('w'));
          if (!doc.exists) return fixedDetail('not-stored');
          return doc.get('consentText') === SITE_CONSENT_TEXTS['waitlist-2026-11-1']
            ? true
            : fixedDetail('wrong-consent');
        },
      ],
      [
        CHECKS.again,
        async () => {
          const res = await send('joinWaitlist', waitlistData(address('w').toUpperCase()));
          if (!ok(res)) return responseDetail(res);
          const submissions = Number((await entry(address('w'))).get('submissions'));
          return submissions === 2 ? true : countDetail('submissions', submissions);
        },
      ],
      [
        CHECKS.honeypot,
        async () => {
          const email = address('h');
          const res = await send('joinWaitlist', waitlistData(email, { companyWebsite: 'x' }));
          if (!ok(res)) return responseDetail(res);
          return (await entry(email)).exists ? fixedDetail('stored') : true;
        },
      ],
      [
        CHECKS.malformed,
        async () => {
          const res = await send('joinWaitlist', waitlistData(`cloudcheck+${runId}@pilotbin`));
          if (res.body.error?.message !== 'INVALID_INPUT') return responseDetail(res);
          return (await entry(`cloudcheck+${runId}@pilotbin`)).exists
            ? fixedDetail('stored')
            : true;
        },
      ],
      [
        CHECKS.contact,
        async () => {
          const res = await send('sendContactMessage', contactData(address('c')));
          if (!ok(res)) return responseDetail(res);
          const found = await messages(address('c'));
          if (found.size !== 1) return countDetail('messages', found.size);
          const doc = found.docs[0];
          const millis = (field: string) =>
            (doc?.get(field) as Timestamp | undefined)?.toMillis() ?? Number.NaN;
          const created = millis('createdAt');
          const deleteAt = millis('deleteAt');
          return deleteAt - created === SITE_CONTACT_RETENTION_MS
            ? true
            : fixedDetail('wrong-delete-at');
        },
      ],
      [
        CHECKS.noAppCheck,
        async () => {
          for (const [name, data] of [
            ['joinWaitlist', waitlistData(address('n'))],
            ['sendContactMessage', contactData(address('n'))],
          ] as const) {
            const res = await send(name, data, 'no-app-check');
            if (res.status !== 401) return countDetail('httpStatus', res.status);
          }
          if ((await entry(address('n'))).exists) return fixedDetail('stored');
          return (await messages(address('n'))).size === 0 ? true : fixedDetail('stored');
        },
      ],
      [
        CHECKS.tokenReuse,
        async () => {
          const appCheck = await token();
          if (appCheck === undefined) return fixedDetail('unexpected-result');
          const url = `${FUNCTIONS}/joinWaitlist`;
          const headers = { 'X-Firebase-AppCheck': appCheck };
          const first = await postJson(url, { data: waitlistData(address('r')) }, headers);
          if (!ok(first)) return responseDetail(first);
          const second = await postJson(url, { data: waitlistData(address('r2')) }, headers);
          if (second.body.error?.message !== 'UNAUTHENTICATED') return responseDetail(second);
          return (await entry(address('r2'))).exists ? fixedDetail('stored') : true;
        },
      ],
      [
        CHECKS.forgedForwarded,
        async () => {
          const before = await ipCounters();
          const res = await send('sendContactMessage', contactData(address('f')), {
            'X-Forwarded-For': '198.51.100.23',
          });
          if (!ok(res)) return responseDetail(res);
          const after = await ipCounters();
          if (after.some((c) => !before.some((b) => b.id === c.id))) {
            return fixedDetail('new-counter');
          }
          const grew = after.filter(
            (c) => (before.find((b) => b.id === c.id)?.count ?? 0) < c.count,
          );
          return grew.length === 1 ? true : fixedDetail('counter-not-counted');
        },
      ],
      [
        CHECKS.rules,
        async () => {
          for (const path of [
            `siteWaitlist/${waitlistDocId(address('w'))}`,
            `siteContactMessages/${(await messages(address('c'))).docs[0]?.id ?? 'none'}`,
          ]) {
            const res = await fetch(`${FIRESTORE}/${path}?key=${cfg.apiKey}`);
            if (res.status !== 403) {
              return res.status === 200
                ? fixedDetail('readable')
                : countDetail('httpStatus', res.status);
            }
          }
          return true;
        },
      ],
    ];
    for (const [name, run] of checks) {
      if (ready) await check(name, run);
      else report(name, false, notRun);
    }
  } finally {
    step = 'cleanup';
    let cleanupFailure: string | undefined;
    let cleaned = false;
    try {
      const batch = db.batch();
      for (const email of made.waitlist)
        batch.delete(db.doc(`siteWaitlist/${waitlistDocId(email)}`));
      for (const email of made.contactEmails) {
        for (const doc of (await messages(email)).docs) batch.delete(doc.ref);
      }
      await batch.commit();
      cleaned = true;
    } catch (error) {
      cleanupFailure = exceptionDetail('cleanup', error);
    }
    report(
      'cleanup: test entries and messages deleted',
      cleaned,
      cleanupFailure ?? fixedDetail('unexpected-result'),
    );
  }
  process.exitCode = outcomes.every(Boolean) ? 0 : 1;
}

main().catch((error: unknown) => {
  say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));
  process.exitCode = 1;
});
