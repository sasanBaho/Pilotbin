import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { companyDocSchema } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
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
import { SEED, seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/** updateCompanySettings and getEntitlement (D-065, D-067) over the real callables. */
let env: RulesTestEnvironment;
let actors: Actors;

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

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

const settings = (changes: unknown, expectedVersion = 1, user = actors.alice) =>
  call('updateCompanySettings', { companyId: COMPANY_A, expectedVersion, changes }, user.idToken);

async function company() {
  let data: unknown;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `companies/${COMPANY_A}`))).data();
  });
  return companyDocSchema.parse(data);
}

async function audit(): Promise<Array<Record<string, unknown>>> {
  let docs: Array<Record<string, unknown>> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).docs.map((d) =>
      d.data(),
    );
  });
  return docs;
}

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const INVALID = failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT');

describe('updateCompanySettings (D-067)', () => {
  it('changes units, negative stock and follow-up timing; versioned and audited', async () => {
    const res = await settings({
      units: [
        { label: '  sq   ft ', precision: 2 },
        { label: 'each', precision: 0 },
      ],
      allowNegativeStock: true,
      followUp: { minHoursBeforeFirst: 12, minHoursBetween: 6, maxPerRequest: 3 },
    });
    expect(res).toEqual({ status: 200, body: { result: { version: 2, changed: true } } });
    const after = await company();
    expect(after.settings.units).toEqual([
      { label: 'sq ft', precision: 2 },
      { label: 'each', precision: 0 },
    ]);
    expect(after.settings.allowNegativeStock).toBe(true);
    expect(after.settings.followUp).toEqual({
      minHoursBeforeFirst: 12,
      minHoursBetween: 6,
      maxPerRequest: 3,
    });
    // Untouched settings stay as they were.
    expect(after.settings.lowStock).toEqual({ digest: false });
    const [entry] = await audit();
    expect(entry).toMatchObject({
      action: 'company.settings_updated',
      metadata: {
        changedFields: 'units,allowNegativeStock,followUp',
        allowNegativeStockFrom: false,
        allowNegativeStockTo: true,
        followUpFrom: '24h/24h/5',
        followUpTo: '12h/6h/3',
        unitCountFrom: 2,
        unitCountTo: 2,
      },
    });
  });

  it('a stale version is STALE_VERSION; an applied retry is a no-op', async () => {
    expect((await settings({ allowNegativeStock: true })).status).toBe(200);
    expect(await settings({ allowNegativeStock: false })).toEqual(
      failure(409, 'ABORTED', 'STALE_VERSION'),
    );
    expect(await settings({ allowNegativeStock: true })).toEqual({
      status: 200,
      body: { result: { version: 2, changed: false } },
    });
  });

  it.each([
    ['a formula-like unit', { units: [{ label: '=HYPERLINK("x")', precision: 0 }] }],
    ['a full-width formula unit', { units: [{ label: '＠cmd', precision: 0 }] }],
    ['a control character', { units: [{ label: 'kg\u0000', precision: 0 }] }],
    [
      'a duplicate unit',
      {
        units: [
          { label: 'Box', precision: 0 },
          { label: 'box', precision: 1 },
        ],
      },
    ],
    ['an empty unit list', { units: [] }],
    ['notificationDefaults (not in this slice)', { notificationDefaults: {} }],
    ['the company name (that is updateCompany)', { name: 'Renamed' }],
  ])('rejects %s with INVALID_INPUT and writes nothing', async (_l, changes) => {
    expect(await settings(changes)).toEqual(INVALID);
    expect((await company()).version).toBe(1);
  });

  it('employees cannot change settings', async () => {
    expect(await settings({ allowNegativeStock: true }, 1, actors.bob)).toEqual(
      failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED'),
    );
  });
});

describe('getEntitlement (D-065, D-067)', () => {
  const get = (user = actors.alice) =>
    call('getEntitlement', { companyId: COMPANY_A }, user.idToken);
  const trialMembers = (SEED['plans/trial'] as { limits: { maxMembers: number } }).limits
    .maxMembers;

  it('a manager sees the plan limits and member usage; an employee does not', async () => {
    const manager = await get();
    expect(manager.body.result).toMatchObject({
      accessMode: 'full',
      subscriptionStatus: 'trialing',
      showTrialBanner: true, // the seeded trial ends within a day
      plan: {
        planId: 'trial',
        limits: expect.objectContaining({ maxMembers: trialMembers }) as unknown,
        usage: { activeMembers: 2, pendingInvites: 0 },
      },
    });
    const employee = await get(actors.bob);
    expect(employee.status).toBe(200);
    expect(employee.body.result).not.toHaveProperty('plan');
  });

  it('the banner shows only within trialBannerDays of the end', async () => {
    await seedSubscription(env, COMPANY_A, {
      trialEndsAt: Timestamp.fromMillis(Date.now() + 20 * 24 * 3600_000),
    });
    expect((await get()).body.result).toMatchObject({ showTrialBanner: false });
  });

  it('a missing trialBannerDays in the config fails closed', async () => {
    const config: Record<string, unknown> = { ...SEED['platformConfig/global'] };
    delete config['trialBannerDays'];
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, 'platformConfig/global'), {
        ...config,
        updatedAt: Timestamp.now(),
        updatedBy: 'test',
      });
    });
    expect(await get(actors.bob)).toEqual(failure(500, 'INTERNAL', 'INTERNAL'));
  });
});
