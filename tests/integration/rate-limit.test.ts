import { randomUUID } from 'node:crypto';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { RATE_LIMITS, windowIndex, type RateLimitName } from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { SEED, seedConfig, TEST_RATE_LIMITS } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * D-066: rate limits through the real callables. The per-user limit runs in the wrapper of the
 * production codebase (ping, ensureProfile, createCompany, updateCompany); the probe codebase
 * skips it, so `probeCompanyQuota` exercises only the per-company counter (the pattern
 * inviteMember will use).
 */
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
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
});

/** Low limits for this suite; everything else as seeded. */
const limits = (
  overrides: Partial<typeof TEST_RATE_LIMITS>,
  config: Record<string, unknown> = {},
) => seedConfig(env, { config: { rateLimits: { ...TEST_RATE_LIMITS, ...overrides }, ...config } });

/**
 * Windows are fixed and UTC-aligned, so a test that straddles a boundary would see a fresh
 * window. Wait for the next window when less than `marginMs` of the current one is left.
 */
async function awayFromBoundary(limit: RateLimitName, marginMs = 8_000): Promise<void> {
  const { windowMs } = RATE_LIMITS[limit];
  const left = windowMs - (Date.now() % windowMs);
  if (left < marginMs) await new Promise((resolve) => setTimeout(resolve, left + 250));
}

/** platformConfig/global as seeded, but without `rateLimits` (a deploy mistake). */
async function withoutRateLimitsConfig(): Promise<void> {
  await seedConfig(env);
  const config: Record<string, unknown> = { ...SEED['platformConfig/global'] };
  delete config['rateLimits'];
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, 'platformConfig/global'), {
      ...config,
      updatedAt: Timestamp.now(),
      updatedBy: 'test',
    });
  });
}

const counterPath = (limit: RateLimitName, subject: string) =>
  `rateLimits/${limit}:${subject}:${String(windowIndex(Date.now(), RATE_LIMITS[limit].windowMs))}`;

async function read(path: string): Promise<Record<string, unknown> | undefined> {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function countOf(limit: RateLimitName, subject: string): Promise<number | undefined> {
  return (await read(counterPath(limit, subject)))?.['count'] as number | undefined;
}

/** The counter of one given window (index), not the one current when the read runs. */
async function countAt(
  limit: RateLimitName,
  subject: string,
  index: number,
): Promise<number | undefined> {
  return (await read(`rateLimits/${limit}:${subject}:${String(index)}`))?.['count'] as
    number | undefined;
}

async function size(path: string): Promise<number> {
  let n = 0;
  await asAdmin(env, async (db) => {
    n = (await getDocs(collection(db, path))).size;
  });
  return n;
}

const ping = (user: TestUser | undefined) => call('ping', {}, user?.idToken);
const ensureProfile = (user: TestUser, data: unknown = {}) =>
  call('ensureProfile', data, user.idToken);
const updateCompany = (user: TestUser, companyId = COMPANY_A) =>
  call(
    'updateCompany',
    { companyId, expectedVersion: 1, changes: { name: 'Renamed' } },
    user.idToken,
  );
const createCompany = (user: TestUser, requestId: string = randomUUID()) =>
  call(
    'createCompany',
    { name: 'Rate Test', timezone: 'America/Toronto', requestId },
    user.idToken,
  );

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const INTERNAL = failure(500, 'INTERNAL', 'INTERNAL');
const INVALID = failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT');
const DENIED = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');

/** RATE_LIMITED carries exactly one detail: whole seconds until the window ends. */
function expectRateLimited(res: CallResult, windowMs: number): void {
  expect(res.status, JSON.stringify(res.body)).toBe(429);
  expect(res.body).toEqual({
    error: {
      status: 'RESOURCE_EXHAUSTED',
      message: 'RATE_LIMITED',
      details: { retryAfterSeconds: expect.any(Number) as number },
    },
  });
  const seconds = (res.body.error?.details as { retryAfterSeconds: number }).retryAfterSeconds;
  expect(Number.isInteger(seconds)).toBe(true);
  expect(seconds).toBeGreaterThanOrEqual(1);
  expect(seconds).toBeLessThanOrEqual(windowMs / 1000);
}

const PER_MINUTE = RATE_LIMITS.writesPerMinutePerUser.windowMs;

describe('per-user limit across all callables (D-066)', () => {
  beforeEach(() => awayFromBoundary('writesPerMinutePerUser'));

  it('allows the limit, refuses the next with retryAfterSeconds, and stops counting', async () => {
    await limits({ writesPerMinutePerUser: 3 });
    const dave = actors.dave;
    for (let i = 0; i < 3; i += 1) expect((await ensureProfile(dave)).status).toBe(200);
    expect(await countOf('writesPerMinutePerUser', `u:${dave.uid}`)).toBe(3);

    expectRateLimited(await ensureProfile(dave), PER_MINUTE);
    expectRateLimited(await ensureProfile(dave), PER_MINUTE);
    // Refused calls only read: the counter stays at the limit.
    expect(await countOf('writesPerMinutePerUser', `u:${dave.uid}`)).toBe(3);
  });

  it('keys on the verified uid: another user, and calls without a token, are unaffected', async () => {
    await limits({ writesPerMinutePerUser: 2 });
    await ensureProfile(actors.dave);
    await ensureProfile(actors.dave);
    expectRateLimited(await ensureProfile(actors.dave), PER_MINUTE);

    expect((await ensureProfile(actors.alice)).status).toBe(200);
    // Public callable without a token: no uid, nothing counted, never limited.
    for (let i = 0; i < 4; i += 1) expect((await ping(undefined)).status).toBe(200);
    expect(await countOf('writesPerMinutePerUser', `u:${actors.alice.uid}`)).toBe(1);
  });

  it('forged claims do not change the key or the budget', async () => {
    await limits({ writesPerMinutePerUser: 1 });
    expect((await ensureProfile(actors.mallory)).status).toBe(200);
    expectRateLimited(await ensureProfile(actors.mallory), PER_MINUTE);
    let ids: string[] = [];
    await asAdmin(env, async (db) => {
      ids = (await getDocs(collection(db, 'rateLimits'))).docs.map((d) => d.id);
    });
    expect(ids).toEqual([
      counterPath('writesPerMinutePerUser', `u:${actors.mallory.uid}`).slice(11),
    ]);
  });

  it('invalid and denied requests count against the budget', async () => {
    await limits({ writesPerMinutePerUser: 3 });
    expect(await ensureProfile(actors.dave, { extra: true })).toEqual(INVALID);
    expect(await updateCompany(actors.dave)).toEqual(DENIED);
    expect(await updateCompany(actors.dave, COMPANY_B)).toEqual(DENIED);
    expectRateLimited(await ensureProfile(actors.dave), PER_MINUTE);
    expect(await countOf('writesPerMinutePerUser', `u:${actors.dave.uid}`)).toBe(3);
  });

  it('read-style and write callables share one budget per user', async () => {
    await limits({ writesPerMinutePerUser: 3 });
    expect((await ping(actors.alice)).status).toBe(200);
    expect((await ensureProfile(actors.alice)).status).toBe(200);
    expect((await updateCompany(actors.alice)).status).toBe(200);
    expectRateLimited(await ping(actors.alice), PER_MINUTE);
    expectRateLimited(await updateCompany(actors.alice), PER_MINUTE);
    expectRateLimited(await createCompany(actors.alice), PER_MINUTE);
  });

  it('a parallel burst from one user never gets past the limit', async () => {
    const limit = 5;
    await limits({ writesPerMinutePerUser: limit });
    const subject = `u:${actors.dave.uid}`;
    const { windowMs } = RATE_LIMITS.writesPerMinutePerUser;
    // Twice the limit is enough to show a burst never gets past it. Every concurrent call
    // starts its own Functions-emulator worker, which loads the whole bundle; on a 2-core CI
    // runner 25 of them at once took over 60 s, so the burst is kept small and the test gets
    // its own timeout.
    const calls = 2 * limit;
    // A slow runner can carry the burst across a minute boundary (windows are UTC-aligned,
    // D-066). Bracket it, and check every window it touched rather than only the current one.
    const first = windowIndex(Date.now(), windowMs);
    const results = await Promise.all(Array.from({ length: calls }, () => ping(actors.dave)));
    const last = windowIndex(Date.now(), windowMs);
    const ok = results.filter((r) => r.status === 200);
    const windows = last - first + 1;
    // Contention is treated as over the limit, so fewer than `limit` may succeed; never more.
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(ok.length).toBeLessThanOrEqual(limit * windows);
    for (const res of results.filter((r) => r.status !== 200)) expectRateLimited(res, PER_MINUTE);
    const counts: number[] = [];
    for (let index = first; index <= last; index += 1) {
      counts.push((await countAt('writesPerMinutePerUser', subject, index)) ?? 0);
    }
    for (const count of counts) expect(count).toBeLessThanOrEqual(limit);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(ok.length);

    // The next call in the same window: refused at the limit; below it (contention losers
    // count as over the limit, so that can happen), allowed and counted.
    const before = windowIndex(Date.now(), windowMs);
    const used = (await countAt('writesPerMinutePerUser', subject, before)) ?? 0;
    const next = await ping(actors.dave);
    if (before === last && windowIndex(Date.now(), windowMs) === last) {
      if (used >= limit) {
        expectRateLimited(next, PER_MINUTE);
        expect(await countAt('writesPerMinutePerUser', subject, last)).toBe(limit);
      } else {
        expect(next.status).toBe(200);
        expect(await countAt('writesPerMinutePerUser', subject, last)).toBe(used + 1);
      }
    }
  }, 180_000);

  it('a missing rateLimits config fails closed: INTERNAL, nothing written', async () => {
    await withoutRateLimitsConfig();
    expect(await ensureProfile(actors.dave)).toEqual(INTERNAL);
    expect(await read(`users/${actors.dave.uid}`)).toBeUndefined();
    expect(await size('rateLimits')).toBe(0);
  });
});

describe('company creations per user per hour (D-066)', () => {
  const PER_HOUR = RATE_LIMITS.companyCreationsPerHourPerUser.windowMs;
  const companiesOf = async (uid: string) => {
    let n = 0;
    await asAdmin(env, async (db) => {
      n = (await getDocs(collection(db, 'companies'))).docs.filter(
        (d) => d.data()['createdBy'] === uid,
      ).length;
    });
    return n;
  };

  beforeEach(() => awayFromBoundary('companyCreationsPerHourPerUser', 30_000));

  it('counts only actual creations; the next is refused, a retry still succeeds', async () => {
    await limits({ companyCreationsPerHourPerUser: 2 }, { maxCompaniesPerUser: 10 });
    const first = randomUUID();
    const created = await createCompany(actors.dave, first);
    expect(created.status).toBe(200);
    const retried = { ...(created.body.result as object), created: false };
    // A retry of the same requestId is not a creation and is not counted.
    expect((await createCompany(actors.dave, first)).body.result).toEqual(retried);
    expect(await countOf('companyCreationsPerHourPerUser', `u:${actors.dave.uid}`)).toBe(1);

    expect((await createCompany(actors.dave)).status).toBe(200);
    expectRateLimited(await createCompany(actors.dave), PER_HOUR);
    expect(await countOf('companyCreationsPerHourPerUser', `u:${actors.dave.uid}`)).toBe(2);
    expect(await companiesOf(actors.dave.uid)).toBe(2);

    // At the limit, the retry of an existing company still returns it.
    expect((await createCompany(actors.dave, first)).body.result).toEqual(retried);
  });

  it('parallel creations stay within the limit', async () => {
    const limit = 2;
    await limits({ companyCreationsPerHourPerUser: limit }, { maxCompaniesPerUser: 10 });
    const calls = 2 * limit + 1;
    const results = await Promise.all(
      Array.from({ length: calls }, () => createCompany(actors.dave)),
    );
    const ok = results.filter((r) => r.status === 200);
    expect(ok.length).toBeLessThanOrEqual(limit);
    for (const res of results.filter((r) => r.status !== 200)) expectRateLimited(res, PER_HOUR);
    expect(await companiesOf(actors.dave.uid)).toBe(ok.length);
    expect(await countOf('companyCreationsPerHourPerUser', `u:${actors.dave.uid}`)).toBe(ok.length);
  }, 60_000);
});

describe('per-company quota (probeCompanyQuota, the inviteMember pattern)', () => {
  const PER_DAY = RATE_LIMITS.invitesPerDayPerCompany.windowMs;
  const quota = (user: TestUser, companyId = COMPANY_A) =>
    call('probeCompanyQuota', { companyId }, user.idToken);

  beforeEach(() => awayFromBoundary('invitesPerDayPerCompany', 30_000));

  it('counts per verified company and refuses beyond the limit, writing nothing', async () => {
    await limits({ invitesPerDayPerCompany: 2 });
    for (const count of [1, 2]) {
      expect(await quota(actors.alice)).toEqual({
        status: 200,
        body: { result: { probe: PROBE_MARKER, companyId: COMPANY_A, role: 'manager', count } },
      });
    }
    expectRateLimited(await quota(actors.alice), PER_DAY);
    expect(await countOf('invitesPerDayPerCompany', `c:${COMPANY_A}`)).toBe(2);
    expect(await size(`companies/${COMPANY_A}/auditLog`)).toBe(2);
  });

  it('callers outside the company are denied and consume nothing', async () => {
    await limits({ invitesPerDayPerCompany: 1 });
    for (const user of [actors.carol, actors.dave, actors.eve, actors.mallory]) {
      expect(await quota(user)).toEqual(DENIED);
    }
    expect(await countOf('invitesPerDayPerCompany', `c:${COMPANY_A}`)).toBeUndefined();
    // Carol's own company has its own counter.
    expect((await quota(actors.carol, COMPANY_B)).status).toBe(200);
    expect((await quota(actors.alice)).status).toBe(200);
    expect(await countOf('invitesPerDayPerCompany', `c:${COMPANY_B}`)).toBe(1);
  });

  it('a missing rateLimits config refuses the quota: INTERNAL, nothing written', async () => {
    await withoutRateLimitsConfig();
    expect(await quota(actors.alice)).toEqual(INTERNAL);
    expect(await size('rateLimits')).toBe(0);
    expect(await size(`companies/${COMPANY_A}/auditLog`)).toBe(0);
  });
});
