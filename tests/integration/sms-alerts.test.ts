import { readFileSync } from 'node:fs';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The company's low-stock texts (D-202) over the real wire: a manager turns them on and chooses
 * an employee; the employee may then set up texts (and only then); removing them takes them off
 * the list; nothing crosses companies. No Twilio credentials exist here, so a chosen employee's
 * code request gets as far as the sender and stops (SMS_UNAVAILABLE): nothing is ever texted.
 * The dispatcher's choices are the functions suite's (dispatch.test.ts).
 */
let env: RulesTestEnvironment;
let actors: Actors;
const SEED = JSON.parse(
  readFileSync(new URL('../../scripts/seed/config.json', import.meta.url), 'utf8'),
) as Record<string, Record<string, unknown>>;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

/** Texts switched on for the project, and both companies on Ultra (D-202: Ultra has texts). */
beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env, {
    config: {
      featureFlags: {
        ...(SEED['platformConfig/global']?.['featureFlags'] as object),
        smsAlerts: true,
      },
      sms: { fromNumber: '+18885550100' },
    },
  });
  await seedTenants(env, actors);
  const hour = 3_600_000;
  for (const companyId of [COMPANY_A, COMPANY_B]) {
    await seedSubscription(env, companyId, {
      status: 'active',
      planId: 'ultra',
      provider: 'stripe',
      currentPeriodEnd: Timestamp.fromMillis(Date.now() + 240 * hour),
    });
  }
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, 'plans/ultra'), {
      ...SEED['plans/ultra'],
      updatedAt: Timestamp.now(),
      updatedBy: 'test',
    });
  });
});

const ok = (result: unknown) => ({ status: 200, body: { result } });
const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const DENIED = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');
const NOT_FOUND = failure(404, 'NOT_FOUND', 'MEMBER_NOT_FOUND');
const NOT_CHOSEN = failure(400, 'FAILED_PRECONDITION', 'SMS_NOT_CHOSEN');

const choose = (token: string, companyId: string, recipients: string[]) =>
  call(
    'updateSmsAlertSettings',
    { companyId, enabled: true, mode: recipients.length === 0 ? 'managers' : 'chosen', recipients },
    token,
  );
async function smsAlerts(companyId = COMPANY_A): Promise<unknown> {
  let value: unknown;
  await asAdmin(env, async (db) => {
    const settings = (await getDoc(doc(db, `companies/${companyId}`))).get('settings') as
      Record<string, unknown> | undefined;
    value = settings?.['smsAlerts'];
  });
  return value;
}

describe('the company’s texts (D-202)', () => {
  it('a manager chooses an employee: uids on the company document, the team listed without numbers', async () => {
    expect(await choose(actors.alice.idToken, COMPANY_A, [actors.bob.uid])).toEqual(
      ok({ changed: true }),
    );
    expect(await smsAlerts()).toMatchObject({
      enabled: true,
      mode: 'chosen',
      recipients: [actors.bob.uid],
      updatedBy: actors.alice.uid,
    });
    const read = await call('getSmsAlertSettings', { companyId: COMPANY_A }, actors.alice.idToken);
    expect(read).toEqual(
      ok({
        available: true,
        onPlan: true,
        enabled: true,
        mode: 'chosen',
        recipients: [actors.bob.uid],
        team: [
          { uid: actors.alice.uid, name: 'Alice Manager', role: 'manager', status: 'no_phone' },
          { uid: actors.bob.uid, name: 'Bob Employee', role: 'employee', status: 'no_phone' },
        ],
      }),
    );
  });

  it('an employee can’t change the company’s texts or read the team', async () => {
    expect(await choose(actors.bob.idToken, COMPANY_A, [actors.bob.uid])).toEqual(DENIED);
    expect(await call('getSmsAlertSettings', { companyId: COMPANY_A }, actors.bob.idToken)).toEqual(
      DENIED,
    );
    expect(await smsAlerts()).toBeUndefined();
  });

  it('another company’s member is never choosable, the same answer as nobody', async () => {
    expect(await choose(actors.carol.idToken, COMPANY_B, [actors.bob.uid])).toEqual(NOT_FOUND);
    expect(await choose(actors.alice.idToken, COMPANY_A, [actors.carol.uid])).toEqual(NOT_FOUND);
    expect(await choose(actors.alice.idToken, COMPANY_A, ['nobodyAtAll0001'])).toEqual(NOT_FOUND);
    expect(await smsAlerts()).toBeUndefined();
    expect(await smsAlerts(COMPANY_B)).toBeUndefined();
  });

  it('an employee sets up texts only while chosen; seeing the status and Off always work', async () => {
    const start = () =>
      call(
        'startSmsVerification',
        { companyId: COMPANY_A, phone: '416 555 0123' },
        actors.bob.idToken,
      );
    expect(await start()).toEqual(NOT_CHOSEN);
    expect(
      await call(
        'updateNotificationSettings',
        { companyId: COMPANY_A, smsStockAlerts: 'on' },
        actors.bob.idToken,
      ),
    ).toEqual(NOT_CHOSEN);
    expect((await call('getSmsStatus', { companyId: COMPANY_A }, actors.bob.idToken)).status).toBe(
      200,
    );
    // The emails stay managers'.
    expect(
      await call(
        'updateNotificationSettings',
        { companyId: COMPANY_A, stockAlerts: 'off' },
        actors.bob.idToken,
      ),
    ).toEqual(DENIED);

    await choose(actors.alice.idToken, COMPANY_A, [actors.bob.uid]);
    // Chosen: the code request passes every check and stops at the (missing) Twilio sender.
    expect(await start()).toEqual(failure(400, 'FAILED_PRECONDITION', 'SMS_UNAVAILABLE'));
    // "No thanks" is remembered, so their Home stops asking.
    expect(
      await call(
        'updateNotificationSettings',
        { companyId: COMPANY_A, smsStockAlerts: 'off' },
        actors.bob.idToken,
      ),
    ).toEqual(ok({ stockAlerts: 'immediate', smsStockAlerts: 'off' }));
  });

  it('removing a chosen member takes them off the list (nobody is texted then)', async () => {
    await choose(actors.alice.idToken, COMPANY_A, [actors.bob.uid]);
    expect(
      await call(
        'removeMember',
        { companyId: COMPANY_A, uid: actors.bob.uid },
        actors.alice.idToken,
      ),
    ).toEqual(ok({ changed: true }));
    expect(await smsAlerts()).toMatchObject({ enabled: true, mode: 'chosen', recipients: [] });
  });

  it('read-only: turning texts off works; turning them back on is refused', async () => {
    await choose(actors.alice.idToken, COMPANY_A, []);
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${COMPANY_A}/billing/subscription`), {
        status: 'canceled',
        currentPeriodEnd: Timestamp.fromMillis(0),
      });
    });
    const off = { companyId: COMPANY_A, enabled: false, mode: 'managers', recipients: [] };
    expect(await call('updateSmsAlertSettings', off, actors.alice.idToken)).toEqual(
      ok({ changed: true }),
    );
    expect(await choose(actors.alice.idToken, COMPANY_A, [])).toEqual(
      failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_READ_ONLY'),
    );
    expect(await smsAlerts()).toMatchObject({ enabled: false });
  });

  it('a client can never write the company’s texts itself (Security Rules)', async () => {
    const alice = env.authenticatedContext(actors.alice.uid).firestore();
    await expect(
      updateDoc(doc(alice, `companies/${COMPANY_A}`), {
        'settings.smsAlerts': { enabled: true, mode: 'managers', recipients: [] },
      }),
    ).rejects.toThrow();
  });
});
