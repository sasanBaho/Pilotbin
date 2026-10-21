import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { companyDocSchema } from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  type DocumentData,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  COMPANY_UNKNOWN,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/** D-058 (updateCompany) and D-059 (write class → access mode), over the real callable. */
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

const setSubscription = (companyId: string, overrides: Record<string, unknown> = {}) =>
  seedSubscription(env, companyId, overrides);

beforeEach(async () => {
  await env.clearFirestore();
  // Every signed-in call passes the per-user rate limiter, which reads platformConfig (D-066).
  await seedConfig(env);
  await seedTenants(env, actors);
  await setSubscription(COMPANY_A);
  await setSubscription(COMPANY_B);
});

async function read(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function auditOf(companyId: string): Promise<DocumentData[]> {
  let docs: DocumentData[] = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, `companies/${companyId}/auditLog`))).docs.map((d) =>
      d.data(),
    );
  });
  return docs;
}

const update = (user: TestUser | undefined, data: unknown) =>
  call('updateCompany', data, user?.idToken);

const body = (changes: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  companyId: COMPANY_A,
  expectedVersion: 1,
  changes,
  ...extra,
});

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const DENIED = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');
const INVALID = failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT');
const STALE = failure(409, 'ABORTED', 'STALE_VERSION');
const READ_ONLY = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_READ_ONLY');
const BLOCKED = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_BLOCKED');

const ADDRESS = {
  line1: ' 12  Main St ',
  city: 'Brampton',
  region: 'ON',
  postalCode: 'M5V 2T6',
  country: 'ca',
};

describe('updateCompany (D-058)', () => {
  it('a manager renames the company: trimmed, versioned, mirrors refreshed, audited', async () => {
    const before = companyDocSchema.parse(await read(`companies/${COMPANY_A}`));
    const res = await update(actors.alice, body({ name: '  Maple   Hardware ' }));
    expect(res).toEqual({ status: 200, body: { result: { version: 2, changed: true } } });

    const after = companyDocSchema.parse(await read(`companies/${COMPANY_A}`));
    expect(after.name).toBe('Maple Hardware');
    expect(after.version).toBe(2);
    expect(after.updatedAt.toMillis()).toBeGreaterThan(before.updatedAt.toMillis());
    // Everything else is untouched.
    expect({ ...after, name: before.name, version: 1, updatedAt: before.updatedAt }).toEqual(
      before,
    );

    // Active members' switcher entries follow the rename; the removed member's does not.
    for (const user of [actors.alice, actors.bob]) {
      expect((await read(`users/${user.uid}/memberships/${COMPANY_A}`))?.['companyName']).toBe(
        'Maple Hardware',
      );
    }
    expect((await read(`users/${actors.eve.uid}/memberships/${COMPANY_A}`))?.['companyName']).toBe(
      before.name,
    );

    const [entry] = await auditOf(COMPANY_A);
    expect(entry).toMatchObject({
      action: 'company.updated',
      actorUid: actors.alice.uid,
      targetId: COMPANY_A,
      metadata: { changedFields: 'name', nameFrom: before.name, nameTo: 'Maple Hardware' },
    });
  });

  it('sets and clears phone and address; their values never reach the audit log', async () => {
    const set = await update(
      actors.alice,
      body({ timezone: 'America/Vancouver', phone: ' +1 416 555 0100 ', address: ADDRESS }),
    );
    expect(set.body.result).toEqual({ version: 2, changed: true });
    const company = companyDocSchema.parse(await read(`companies/${COMPANY_A}`));
    expect(company.phone).toBe('+1 416 555 0100');
    expect(company.address).toEqual({ ...ADDRESS, line1: '12 Main St', country: 'CA' });
    expect(company.timezone).toBe('America/Vancouver');

    const clear = await update(
      actors.alice,
      body({ phone: null, address: null }, { expectedVersion: 2 }),
    );
    expect(clear.body.result).toEqual({ version: 3, changed: true });
    const cleared = await read(`companies/${COMPANY_A}`);
    expect(cleared).not.toHaveProperty('phone');
    expect(cleared).not.toHaveProperty('address');

    const audit = await auditOf(COMPANY_A);
    expect(audit).toHaveLength(2);
    // Random identifiers (request ID, uid) can contain any short digit or letter run, so
    // they are left out of the scan, and the whole values are searched for.
    const RANDOM_IDS = new Set(['requestId', 'actorUid', 'targetId']);
    const logged = JSON.stringify(audit, (key, value: unknown) =>
      RANDOM_IDS.has(key) ? undefined : value,
    );
    for (const personal of ['416 555 0100', '4165550100', 'Main St', 'M5V', 'Brampton'])
      expect(logged).not.toContain(personal);
    expect(
      audit.map((e) => (e['metadata'] as Record<string, unknown>)['changedFields']).sort(),
    ).toEqual(['phone,address', 'timezone,phone,address'].sort());
  });

  it.each([
    ['an employee of the company', 'bob'],
    ['a removed manager', 'eve'],
    ['a manager of another company', 'carol'],
    ['a signed-in user with no company', 'dave'],
  ] as const)(
    'denies %s with the uniform PERMISSION_DENIED and changes nothing',
    async (_label, who) => {
      const before = await read(`companies/${COMPANY_A}`);
      expect(await update(actors[who], body({ name: 'Hijacked Co' }))).toEqual(DENIED);
      expect(await read(`companies/${COMPANY_A}`)).toEqual(before);
      expect(await auditOf(COMPANY_A)).toEqual([]);
    },
  );

  it('gives an unknown company the same denial as a foreign one', async () => {
    expect(
      await update(actors.alice, body({ name: 'X Co' }, { companyId: COMPANY_UNKNOWN })),
    ).toEqual(DENIED);
    expect(await update(actors.alice, body({ name: 'X Co' }, { companyId: COMPANY_B }))).toEqual(
      DENIED,
    );
  });

  it('requires sign-in', async () => {
    expect(await update(undefined, body({ name: 'X Co' }))).toEqual(
      failure(401, 'UNAUTHENTICATED', 'UNAUTHENTICATED'),
    );
  });

  it.each([
    'createdAt',
    'createdBy',
    'status',
    'planId',
    'accessMode',
    'deletion',
    'settings',
    'version',
    'subscription',
    'trialEndsAt',
    'companiesCreatedCount',
    'members',
    'currency',
    'businessType',
  ])('rejects the forbidden field %s and changes nothing', async (field) => {
    const before = await read(`companies/${COMPANY_A}`);
    expect(await update(actors.alice, body({ name: 'X Co', [field]: 'x' }))).toEqual(INVALID);
    expect(await read(`companies/${COMPANY_A}`)).toEqual(before);
  });

  it.each([
    ['a top-level role', body({ name: 'X Co' }, { role: 'manager' })],
    ['an empty change', body({})],
    ['a bad phone', body({ phone: 'call me' })],
    ['a control character', body({ name: 'Bad\u0000Name' })],
  ])('rejects %s as INVALID_INPUT', async (_label, data) => {
    expect(await update(actors.alice, data)).toEqual(INVALID);
  });

  it('refuses a stale version, but treats an already-applied retry as success', async () => {
    expect((await update(actors.alice, body({ name: 'Maple Hardware' }))).status).toBe(200);
    // The same request again (e.g. the first response was lost): nothing to do, no new entry.
    expect((await update(actors.alice, body({ name: 'Maple Hardware' }))).body.result).toEqual({
      version: 2,
      changed: false,
    });
    expect(await auditOf(COMPANY_A)).toHaveLength(1);
    // A different edit based on version 1 would overwrite someone's change.
    expect(await update(actors.alice, body({ name: 'Other Name' }))).toEqual(STALE);
    expect((await read(`companies/${COMPANY_A}`))?.['name']).toBe('Maple Hardware');
  });
});

describe('access mode (D-059): updateCompany is a write', () => {
  it.each([
    ['an expired trial (trial_expired)', { status: 'trial_expired' }, READ_ONLY],
    [
      'a trial past its end that the scheduler has not marked yet',
      { trialEndsAt: Timestamp.fromMillis(Date.now() - 1000) },
      READ_ONLY,
    ],
    ['a suspended company', { status: 'suspended' }, BLOCKED],
  ])('is refused for %s and changes nothing', async (_label, subscription, expected) => {
    await setSubscription(COMPANY_A, subscription);
    const before = await read(`companies/${COMPANY_A}`);
    expect(await update(actors.alice, body({ name: 'Maple Hardware' }))).toEqual(expected);
    expect(await read(`companies/${COMPANY_A}`)).toEqual(before);
    expect(await auditOf(COMPANY_A)).toEqual([]);
  });

  it('fails closed when the company has no subscription', async () => {
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `companies/${COMPANY_A}/billing/subscription`), { status: 'trialing' });
    });
    expect(await update(actors.alice, body({ name: 'Maple Hardware' }))).toEqual(
      failure(500, 'INTERNAL', 'INTERNAL'),
    );
  });
});
