import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { companyDocSchema } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp, updateDoc } from 'firebase/firestore';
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

/** companies/A as stored before the D-070 migration: hours, phone and address. Written raw. */
async function storeOldShape(): Promise<void> {
  await asAdmin(env, async (db) => {
    const ref = doc(db, `companies/${COMPANY_A}`);
    const data = (await getDoc(ref)).data() ?? {};
    await setDoc(ref, {
      ...data,
      settings: {
        ...(data['settings'] as object),
        followUp: { minHoursBeforeFirst: 36, minHoursBetween: 24, maxPerRequest: 5 },
      },
      phone: '+1 416 555 0100',
      address: { line1: '12 Main St', city: 'Brampton', country: 'CA' },
    });
  });
}

describe('updateCompanySettings (D-067, D-070)', () => {
  it('changes negative stock and follow-up timing in days; versioned and audited', async () => {
    const res = await settings({
      allowNegativeStock: true,
      followUp: { minDaysBeforeFirst: 2, minDaysBetween: 1, maxPerRequest: 3 },
    });
    expect(res).toEqual({ status: 200, body: { result: { version: 2, changed: true } } });
    const after = await company();
    expect(after.settings.allowNegativeStock).toBe(true);
    expect(after.settings.followUp).toEqual({
      minDaysBeforeFirst: 2,
      minDaysBetween: 1,
      maxPerRequest: 3,
    });
    // Untouched settings stay as they were, units included (no longer edited here, D-070).
    expect(after.settings.lowStock).toEqual({ digest: false });
    expect(after.settings.units).toEqual([
      { label: 'each', precision: 0 },
      { label: 'kg', precision: 3 },
    ]);
    const [entry] = await audit();
    expect(entry).toMatchObject({
      action: 'company.settings_updated',
      metadata: {
        changedFields: 'allowNegativeStock,followUp',
        allowNegativeStockFrom: false,
        allowNegativeStockTo: true,
        followUpFrom: '1d/1d/5',
        followUpTo: '2d/1d/3',
      },
    });
  });

  it('a company still in the pre-D-070 shape is refused (the tolerant read is gone): INTERNAL, nothing written', async () => {
    await storeOldShape();
    expect(await settings({ allowNegativeStock: true })).toEqual(
      failure(500, 'INTERNAL', 'INTERNAL'),
    );
    let raw: Record<string, unknown> | undefined;
    await asAdmin(env, async (db) => {
      raw = (await getDoc(doc(db, `companies/${COMPANY_A}`))).data();
    });
    expect(raw?.['version']).toBe(1);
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
    ['units (no longer edited here, D-070)', { units: [{ label: 'box', precision: 0 }] }],
    [
      'follow-up in hours (the old shape)',
      { followUp: { minHoursBeforeFirst: 24, minHoursBetween: 24, maxPerRequest: 5 } },
    ],
    ['31 days', { followUp: { minDaysBeforeFirst: 31, minDaysBetween: 1, maxPerRequest: 5 } }],
    ['0 days', { followUp: { minDaysBeforeFirst: 1, minDaysBetween: 0, maxPerRequest: 5 } }],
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

describe('what employees can do (D-135, slice 2)', () => {
  const ALL = {
    addItems: true,
    editItems: false,
    setStockLevels: true,
    addCustomFields: true,
    receiveDeliveries: true,
  };
  const addItemAs = (user: typeof actors.bob) =>
    call(
      'createItem',
      {
        companyId: COMPANY_A,
        requestId: crypto.randomUUID(),
        item: {
          name: `Switch probe ${crypto.randomUUID().slice(0, 8)}`,
          categoryId: null,
          supplierId: null,
          locationId: null,
          unit: { label: 'each' },
          precision: 0,
          quantity: 1,
          minQuantity: null,
          custom: {},
        },
      },
      user.idToken,
    );

  it('nothing stored reads as the defaults: saving them changes nothing and writes nothing', async () => {
    expect((await company()).settings.employees).toBeUndefined();
    expect(await settings({ employees: ALL })).toEqual({
      status: 200,
      body: { result: { version: 1, changed: false } },
    });
    expect(await audit()).toEqual([]);
  });

  it('a manager turns "Add items" off: all six stored (the five sent, the sixth kept), audited, and the employee is refused at once', async () => {
    expect((await addItemAs(actors.bob)).status).toBe(200);
    expect(await settings({ employees: { ...ALL, addItems: false } })).toEqual({
      status: 200,
      body: { result: { version: 2, changed: true } },
    });
    // Sent without "See item costs" (as a web app older than D-136 A3): kept as it was, off.
    expect((await company()).settings.employees).toEqual({
      ...ALL,
      addItems: false,
      seeItemCosts: false,
    });
    expect((await audit()).filter((e) => e['action'] === 'company.settings_updated')).toEqual([
      expect.objectContaining({
        action: 'company.settings_updated',
        actorUid: actors.alice.uid,
        metadata: { changedFields: 'employees', employees_addItems: 'off' },
      }),
    ]);
    expect(await addItemAs(actors.bob)).toEqual(
      failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED'),
    );
    // A manager is never limited by a switch.
    expect((await addItemAs(actors.alice)).status).toBe(200);
    // On again: the employee adds items again.
    expect(await settings({ employees: ALL }, 2)).toMatchObject({ status: 200 });
    expect((await addItemAs(actors.bob)).status).toBe(200);
  });

  it('an employee cannot save the switches', async () => {
    expect(await settings({ employees: { ...ALL, editItems: true } }, 1, actors.bob)).toEqual(
      failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED'),
    );
    expect((await company()).settings.employees).toBeUndefined();
  });

  it('a stale version is refused', async () => {
    expect(await settings({ employees: { ...ALL, editItems: true } }, 9)).toMatchObject({
      body: { error: { message: 'STALE_VERSION' } },
    });
    expect((await company()).settings.employees).toBeUndefined();
  });

  it('a partial or unknown switch is INVALID_INPUT', async () => {
    expect(await settings({ employees: { editItems: true } })).toEqual(INVALID);
    expect(await settings({ employees: { ...ALL, manageMembers: true } })).toEqual(INVALID);
    expect((await company()).version).toBe(1);
  });

  it('"See item costs" (D-136 A3): on and off over the wire, audited; a five-key save keeps it', async () => {
    expect(await settings({ employees: { ...ALL, seeItemCosts: true } })).toMatchObject({
      status: 200,
    });
    expect((await company()).settings.employees).toEqual({ ...ALL, seeItemCosts: true });
    expect(await settings({ employees: { ...ALL, editItems: true } }, 2)).toMatchObject({
      status: 200,
    });
    expect((await company()).settings.employees?.seeItemCosts).toBe(true);
    expect(
      await settings({ employees: { ...ALL, editItems: true, seeItemCosts: false } }, 3),
    ).toMatchObject({
      status: 200,
    });
    const metadata = (await audit())
      .filter((e) => e['action'] === 'company.settings_updated')
      .map((e) => e['metadata']);
    expect(metadata).toEqual(
      expect.arrayContaining([
        { changedFields: 'employees', employees_seeItemCosts: 'on' },
        { changedFields: 'employees', employees_seeItemCosts: 'off' },
      ]),
    );
  });

  it('the currency (D-136 A3): stored as a code, audited as codes; an unknown code is INVALID_INPUT', async () => {
    expect(await settings({ currency: 'CAD' })).toEqual({
      status: 200,
      body: { result: { version: 2, changed: true } },
    });
    expect((await company()).settings.currency).toBe('CAD');
    expect(
      (await audit()).find((e) => e['action'] === 'company.settings_updated')?.['metadata'],
    ).toEqual({ changedFields: 'currency', currencyFrom: 'USD', currencyTo: 'CAD' });
    expect(await settings({ currency: 'JPY' }, 2)).toEqual(INVALID);
    expect(await settings({ currency: 'EUR' }, 2, actors.bob)).toEqual(
      failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED'),
    );
  });

  it('read-only (deactivated): refused, nothing written', async () => {
    await asAdmin(env, (db) =>
      updateDoc(doc(db, `companies/${COMPANY_A}`), { status: 'deactivated' }),
    );
    expect(await settings({ employees: { ...ALL, editItems: true } })).toEqual(
      failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_READ_ONLY'),
    );
    expect((await company()).settings.employees).toBeUndefined();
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
    const days = (SEED['platformConfig/global'] as { trialBannerDays: number }).trialBannerDays;
    await seedSubscription(env, COMPANY_A, {
      trialEndsAt: Timestamp.fromMillis(Date.now() + (days + 2) * 24 * 3600_000),
    });
    expect((await get()).body.result).toMatchObject({ showTrialBanner: false });
    await seedSubscription(env, COMPANY_A, {
      trialEndsAt: Timestamp.fromMillis(Date.now() + (days - 1) * 24 * 3600_000),
    });
    expect((await get()).body.result).toMatchObject({ showTrialBanner: true });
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
