import { createHash, randomUUID } from 'node:crypto';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  companyDocSchema,
  DEFAULT_COMPANY_SETTINGS,
  memberDocSchema,
  membershipMirrorDocSchema,
  subscriptionDocSchema,
  userDocSchema,
} from '@pilotbin/shared';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
  type DocumentData,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, createUser, markEmailVerified, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig, seededConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await clearAuth();
  await seedConfig(env);
});

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEZONE = 'America/Toronto';

/** Independent re-derivation of D-034 (first 128 bits of SHA-256(uid|requestId), hex). */
const expectedId = (uid: string, requestId: string) =>
  createHash('sha256').update(`${uid}|${requestId}`).digest('hex').slice(0, 32);

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const INVALID = failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT');
const LIMIT = failure(400, 'FAILED_PRECONDITION', 'COMPANY_LIMIT_REACHED');
const UNVERIFIED = failure(400, 'FAILED_PRECONDITION', 'EMAIL_NOT_VERIFIED');
const INTERNAL = failure(500, 'INTERNAL', 'INTERNAL');

async function verifiedUser(name = 'ada', displayName = 'Ada Lovelace'): Promise<TestUser> {
  return markEmailVerified(await createUser(`${name}@example.com`, displayName));
}

const input = (overrides: Record<string, unknown> = {}) => ({
  name: '  Acme   Signs ',
  timezone: TIMEZONE,
  requestId: randomUUID(),
  ...overrides,
});

const create = (user: TestUser | undefined, data: unknown) =>
  call('createCompany', data, user?.idToken);

async function read(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function list(path: string): Promise<DocumentData[]> {
  let docs: DocumentData[] = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => d.data());
  });
  return docs;
}

async function companiesCreatedBy(uid: string): Promise<string[]> {
  let ids: string[] = [];
  await asAdmin(env, async (db) => {
    const snap = await getDocs(query(collection(db, 'companies'), where('createdBy', '==', uid)));
    ids = snap.docs.map((d) => d.id);
  });
  return ids;
}

/** Everything createCompany may write for (uid, companyId). */
async function footprint(uid: string, companyId: string) {
  return {
    company: await read(`companies/${companyId}`),
    members: await list(`companies/${companyId}/members`),
    billing: await list(`companies/${companyId}/billing`),
    audit: await list(`companies/${companyId}/auditLog`),
    usage: await read(`companies/${companyId}/meta/usage`),
    mirror: await read(`users/${uid}/memberships/${companyId}`),
    user: await read(`users/${uid}`),
  };
}

const companyIdOf = (res: CallResult) => (res.body.result as { companyId: string }).companyId;

describe('createCompany — happy path', () => {
  it('creates all seven documents in one go, each valid against its schema', async () => {
    const ada = await verifiedUser();
    const data = input();
    const res = await create(ada, data);
    const companyId = expectedId(ada.uid, data.requestId);
    expect(res).toEqual({ status: 200, body: { result: { companyId, created: true } } });

    const f = await footprint(ada.uid, companyId);
    const company = companyDocSchema.parse(f.company);
    expect(company).toMatchObject({
      name: 'Acme Signs',
      timezone: TIMEZONE,
      status: 'active',
      planId: 'trial',
      accessMode: 'full',
      createdBy: ada.uid,
      version: 1,
      settings: { ...DEFAULT_COMPANY_SETTINGS, units: seededConfig.defaultUnits },
    });

    expect(f.members).toHaveLength(1);
    expect(memberDocSchema.parse(f.members[0])).toMatchObject({
      uid: ada.uid,
      email: 'ada@example.com',
      displayName: 'Ada Lovelace',
      role: 'manager',
      status: 'active',
      invitedBy: null,
    });
    expect(membershipMirrorDocSchema.parse(f.mirror)).toMatchObject({
      companyId,
      companyName: 'Acme Signs',
      role: 'manager',
      status: 'active',
    });

    expect(f.billing).toHaveLength(1);
    const subscription = subscriptionDocSchema.parse(f.billing[0]);
    expect(subscription).toMatchObject({
      status: 'trialing',
      planId: 'trial',
      provider: 'none',
      cancelAtPeriodEnd: false,
    });
    expect(subscription.trialEndsAt.toMillis() - subscription.trialStartedAt.toMillis()).toBe(
      seededConfig.trialDays * DAY_MS,
    );

    expect(userDocSchema.parse(f.user)).toMatchObject({
      companiesCreatedCount: 1,
      emailVerified: true,
    });
    // D-067: the usage counters start with the founding manager.
    expect(f.usage).toEqual({
      activeMemberCount: 1,
      pendingInviteCount: 0,
      itemCount: 0,
      storageBytes: 0,
    });
    expect(f.audit).toHaveLength(1);
    expect(auditEntryDocSchema.parse(f.audit[0])).toMatchObject({
      action: 'company.created',
      actorType: 'user',
      actorUid: ada.uid,
      targetId: companyId,
      requestId: data.requestId,
    });
  });

  it('makes the creator a working manager of the new company (task 4 context)', async () => {
    const ada = await verifiedUser();
    const companyId = companyIdOf(await create(ada, input()));
    const res = await call('probeManagerWrite', { companyId, role: 'employee' }, ada.idToken);
    expect(res.body.result).toMatchObject({ companyId, role: 'manager' });
  });

  it('reads the trial length from platformConfig, not a constant', async () => {
    await seedConfig(env, { config: { trialDays: 7 } });
    const ada = await verifiedUser();
    const companyId = companyIdOf(await create(ada, input()));
    const sub = subscriptionDocSchema.parse((await list(`companies/${companyId}/billing`))[0]);
    expect(sub.trialEndsAt.toMillis() - sub.trialStartedAt.toMillis()).toBe(7 * DAY_MS);
  });

  it('copies default units, each with its precision, from platformConfig', async () => {
    const defaultUnits = [
      { label: 'crate', precision: 0 },
      { label: 'sq m', precision: 2 },
      { label: 'cu m', precision: 3 },
    ];
    await seedConfig(env, { config: { defaultUnits } });
    const ada = await verifiedUser();
    const companyId = companyIdOf(await create(ada, input()));
    expect((await read(`companies/${companyId}`))?.['settings']).toMatchObject({
      units: defaultUnits,
    });
  });

  it('bumps the counter on an existing profile without touching user-editable fields', async () => {
    const ada = await verifiedUser();
    await call('ensureProfile', {}, ada.idToken);
    await asAdmin(env, async (db) => {
      await setDoc(
        doc(db, `users/${ada.uid}`),
        { displayName: 'Countess', locale: 'en-CA', companiesCreatedCount: 2 },
        { merge: true },
      );
    });
    const companyId = companyIdOf(await create(ada, input()));
    const user = userDocSchema.parse(await read(`users/${ada.uid}`));
    expect(user).toMatchObject({
      companiesCreatedCount: 3,
      displayName: 'Countess',
      locale: 'en-CA',
    });
    expect((await list(`companies/${companyId}/members`))[0]).toMatchObject({
      displayName: 'Countess',
    });
  });
});

describe('createCompany — idempotency and the deterministic ID', () => {
  it('a retry with the same requestId returns the same company and writes nothing new', async () => {
    const ada = await verifiedUser();
    const data = input();
    const first = await create(ada, data);
    const companyId = companyIdOf(first);
    const before = await footprint(ada.uid, companyId);

    // Even a changed name in the retry does not alter the original.
    const second = await create(ada, { ...data, name: 'Different Name' });
    expect(second).toEqual({ status: 200, body: { result: { companyId, created: false } } });
    expect(await footprint(ada.uid, companyId)).toEqual(before);
    expect(await companiesCreatedBy(ada.uid)).toEqual([companyId]);
  });

  it(
    'ten parallel calls with the same requestId create exactly one company',
    async () => {
      const ada = await verifiedUser();
      const data = input();
      const results = await Promise.all(Array.from({ length: 10 }, () => create(ada, data)));
      const companyId = expectedId(ada.uid, data.requestId);
      for (const res of results) {
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(companyIdOf(res)).toBe(companyId);
      }
      const created = results.map((r) => (r.body.result as { created: boolean }).created);
      expect(created.filter(Boolean)).toHaveLength(1);

      const f = await footprint(ada.uid, companyId);
      expect(await companiesCreatedBy(ada.uid)).toEqual([companyId]);
      expect(f.members).toHaveLength(1);
      expect(f.billing).toHaveLength(1);
      expect(f.audit).toHaveLength(1);
      expect(f.user?.['companiesCreatedCount']).toBe(1);
    },
    RACE_TIMEOUT_MS,
  );

  it('the same requestId from two users gives two different companies', async () => {
    const ada = await verifiedUser('ada');
    const bob = await verifiedUser('bob', 'Bob');
    const requestId = randomUUID();
    const adaId = companyIdOf(await create(ada, input({ requestId })));
    const bobRes = await create(bob, input({ requestId }));
    expect(bobRes.body.result).toEqual({
      companyId: expectedId(bob.uid, requestId),
      created: true,
    });
    expect(companyIdOf(bobRes)).not.toBe(adaId);
    expect((await read(`companies/${adaId}`))?.['createdBy']).toBe(ada.uid);
  });
});

describe('createCompany — per-user cap from platformConfig.maxCompaniesPerUser', () => {
  it('stops at the configured cap', async () => {
    await seedConfig(env, { config: { maxCompaniesPerUser: 2 } });
    const ada = await verifiedUser();
    expect((await create(ada, input())).status).toBe(200);
    expect((await create(ada, input())).status).toBe(200);
    const third = input();
    expect(await create(ada, third)).toEqual(LIMIT);
    expect(await read(`companies/${expectedId(ada.uid, third.requestId)}`)).toBeUndefined();
    expect((await read(`users/${ada.uid}`))?.['companiesCreatedCount']).toBe(2);
  });

  // A contention test: every call's transaction writes the same profile and trial-claim
  // documents, so most are retried with back-off and the run time depends on the machine (it took
  // over 20 s on GitHub's runner with 10 calls). A small cap with more than twice as many calls
  // still proves the cap holds under concurrency; the explicit timeout covers slow runners.
  it('parallel calls with different requestIds cannot exceed the cap', async () => {
    const cap = 2;
    await seedConfig(env, { config: { maxCompaniesPerUser: cap } });
    const ada = await verifiedUser();
    const calls = 2 * cap + 1;
    const results = await Promise.all(Array.from({ length: calls }, () => create(ada, input())));
    const ok = results.filter((r) => r.status === 200);
    const limited = results.filter((r) => r.status !== 200);
    for (const res of limited) expect(res).toEqual(LIMIT);
    expect(ok).toHaveLength(cap);
    expect(limited).toHaveLength(calls - cap);
    expect((await companiesCreatedBy(ada.uid)).sort()).toEqual(ok.map(companyIdOf).sort());
    expect((await read(`users/${ada.uid}`))?.['companiesCreatedCount']).toBe(cap);
  }, 60_000);

  it(
    'a retry of an already-created company still succeeds at the cap',
    async () => {
      await seedConfig(env, { config: { maxCompaniesPerUser: 1 } });
      const ada = await verifiedUser();
      const data = input();
      const companyId = companyIdOf(await create(ada, data));
      expect(await create(ada, input())).toEqual(LIMIT);
      expect((await create(ada, data)).body.result).toEqual({ companyId, created: false });
    },
    RACE_TIMEOUT_MS,
  );
});

describe('createCompany — rejected input and callers', () => {
  it.each([
    ['role', { role: 'manager' }],
    ['planId', { planId: 'enterprise' }],
    ['status', { status: 'active' }],
    ['trialEndsAt', { trialEndsAt: '2099-01-01T00:00:00Z' }],
    ['companyId', { companyId: 'a'.repeat(32) }],
    ['uid', { uid: 'someone-else' }],
    ['createdBy', { createdBy: 'someone-else' }],
    ['companiesCreatedCount', { companiesCreatedCount: 0 }],
    ['accessMode', { accessMode: 'full' }],
    ['settings', { settings: { allowNegativeStock: true } }],
  ])('rejects a server-owned field: %s', async (_field, extra) => {
    const ada = await verifiedUser();
    const data = input(extra);
    expect(await create(ada, data)).toEqual(INVALID);
    expect(await footprint(ada.uid, expectedId(ada.uid, data.requestId))).toEqual({
      company: undefined,
      members: [],
      billing: [],
      audit: [],
      mirror: undefined,
      user: undefined,
    });
  });

  it.each([
    ['a one-letter name', { name: 'A' }],
    ['an over-long name', { name: 'x'.repeat(81) }],
    ['an unknown timezone', { timezone: 'Mars/Olympus' }],
    ['a non-UUID requestId', { requestId: 'retry-1' }],
    ['a missing requestId', { requestId: undefined }],
  ])('rejects %s', async (_label, overrides) => {
    const ada = await verifiedUser();
    expect(await create(ada, input(overrides))).toEqual(INVALID);
    expect(await companiesCreatedBy(ada.uid)).toEqual([]);
  });

  it('requires a verified email (FR-AUTH-02) and writes nothing, not even a profile', async () => {
    const eve = await createUser('eve@example.com', 'Eve');
    const data = input();
    expect(await create(eve, data)).toEqual(UNVERIFIED);
    expect(await footprint(eve.uid, expectedId(eve.uid, data.requestId))).toMatchObject({
      company: undefined,
      user: undefined,
    });
    // A stale "verified" profile mirror does not help: the token decides.
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `users/${eve.uid}`), { emailVerified: true });
    });
    expect(await create(eve, input())).toEqual(UNVERIFIED);
  });

  it('rejects anonymous callers', async () => {
    expect(await create(undefined, input())).toEqual(
      failure(401, 'UNAUTHENTICATED', 'UNAUTHENTICATED'),
    );
  });
});

describe('createCompany — atomicity and fail-closed config', () => {
  it('a failure midway (after all other writes were queued) leaves no partial company', async () => {
    const ada = await verifiedUser();
    await call('ensureProfile', {}, ada.idToken);
    const profileBefore = await read(`users/${ada.uid}`);
    const data = input();
    expect(await call('probeCreateCompanyFault', data, ada.idToken)).toEqual(INTERNAL);
    expect(await footprint(ada.uid, expectedId(ada.uid, data.requestId))).toEqual({
      company: undefined,
      members: [],
      billing: [],
      audit: [],
      usage: undefined,
      mirror: undefined,
      user: profileBefore,
    });
    // And the same requestId then works normally.
    expect((await create(ada, data)).body.result).toMatchObject({ created: true });
  });

  it('a failure midway does not create a missing profile either', async () => {
    const ada = await verifiedUser();
    expect(await call('probeCreateCompanyFault', input(), ada.idToken)).toEqual(INTERNAL);
    expect(await read(`users/${ada.uid}`)).toBeUndefined();
  });

  const without = (path: string, key: string) => async () => {
    await asAdmin(env, async (db) => {
      const data = (await getDoc(doc(db, path))).data() ?? {};
      await setDoc(
        doc(db, path),
        Object.fromEntries(Object.entries(data).filter(([k]) => k !== key)),
      );
    });
  };
  const remove = (path: string) => async () => {
    await asAdmin(env, async (db) => {
      await deleteDoc(doc(db, path));
    });
  };

  it.each<[string, () => Promise<void>]>([
    ['platformConfig/global is missing', remove('platformConfig/global')],
    ['plans/trial is missing', remove('plans/trial')],
    ['trialDays is missing', without('platformConfig/global', 'trialDays')],
    ['maxCompaniesPerUser is missing', without('platformConfig/global', 'maxCompaniesPerUser')],
    ['defaultUnits is missing', without('platformConfig/global', 'defaultUnits')],
    [
      'maxCompaniesPerUser is invalid',
      () => seedConfig(env, { config: { maxCompaniesPerUser: 0 } }),
    ],
    ['the trial plan is inactive', () => seedConfig(env, { plan: { active: false } })],
    [
      'defaultUnits uses the old string shape',
      () => seedConfig(env, { config: { defaultUnits: ['each', 'box'] } }),
    ],
    [
      'defaultUnits has more than 100 units',
      () =>
        seedConfig(env, {
          config: {
            defaultUnits: Array.from({ length: 101 }, (_, i) => ({
              label: `u${String(i)}`,
              precision: 0,
            })),
          },
        }),
    ],
    [
      'a default unit has an out-of-range precision',
      () => seedConfig(env, { config: { defaultUnits: [{ label: 'kg', precision: 4 }] } }),
    ],
  ])('fails closed when %s', async (_label, breakConfig) => {
    await breakConfig();
    const ada = await verifiedUser();
    expect(await create(ada, input())).toEqual(INTERNAL);
    expect(await companiesCreatedBy(ada.uid)).toEqual([]);
    expect(await read(`users/${ada.uid}`)).toBeUndefined();
  });
});
