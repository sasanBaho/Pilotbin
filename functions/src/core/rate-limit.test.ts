import { fixedClock, windowIndex } from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A fake Firestore: documents by path, a scripted transaction outcome, recorded writes. */
const fake = vi.hoisted(() => ({
  docs: new Map<string, unknown>(),
  writes: [] as Array<{ path: string; data: Record<string, unknown> }>,
  /** Thrown by runTransaction instead of running it (simulates Firestore failures). */
  txError: undefined as Error | undefined,
  configGets: 0,
}));

vi.mock('firebase-functions/logger', () => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('./admin', () => {
  const ref = (path: string) => ({
    path,
    get: () => {
      if (path === 'platformConfig/global') fake.configGets += 1;
      const data = fake.docs.get(path);
      return Promise.resolve({ exists: data !== undefined, data: () => data });
    },
  });
  const tx = {
    get: (r: { path: string }) => {
      const data = fake.docs.get(r.path);
      return Promise.resolve({ exists: data !== undefined, data: () => data });
    },
    set: (r: { path: string }, data: Record<string, unknown>) => {
      fake.writes.push({ path: r.path, data });
    },
  };
  return {
    db: () => ({
      doc: ref,
      runTransaction: async (fn: (t: typeof tx) => Promise<unknown>) => {
        if (fake.txError !== undefined) throw fake.txError;
        return fn(tx);
      },
    }),
  };
});

import { AppError, RateLimitedError } from './errors';
import { classifyLimiterFailure, createUserRateLimiter } from './rate-limit';

const NOW = new Date('2026-10-20T14:37:12.345Z');
const MINUTE_INDEX = windowIndex(NOW.getTime(), 60_000);
const COUNTER = `rateLimits/writesPerMinutePerUser:u:ada:${String(MINUTE_INDEX)}`;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const config = (writesPerMinutePerUser = 3) => ({
  trialDays: 30,
  repeatTrialDays: 0,
  maxCompaniesPerUser: 5,
  inviteExpiryDays: 7,
  recentSignInMinutes: 5,
  trialBannerDays: 7,
  rateLimits: {
    writesPerMinutePerUser,
    companyCreationsPerHourPerUser: 5,
    invitesPerDayPerCompany: 20,
  },
  defaultUnits: [{ label: 'each', precision: 0 }],
  defaultTimezone: 'America/Toronto',
  updatedAt: ts(0),
  updatedBy: 'test',
});
const counter = (count: number) => ({
  limit: 'writesPerMinutePerUser',
  subject: 'u:ada',
  windowStart: ts(MINUTE_INDEX * 60_000),
  count,
  expiresAt: ts(MINUTE_INDEX * 60_000 + 60_000 + 86_400_000),
});
const key = { operation: 'ensureProfile', uid: 'ada', requestId: 'req-1' };
const limiter = (cacheMs = 0) => createUserRateLimiter({ clock: fixedClock(NOW), cacheMs });

async function outcome(promise: Promise<unknown>) {
  try {
    await promise;
    return { code: 'allowed' };
  } catch (error) {
    if (error instanceof AppError) return { code: error.code, details: error.details };
    throw error;
  }
}

beforeEach(() => {
  fake.docs.clear();
  fake.writes.length = 0;
  fake.txError = undefined;
  fake.configGets = 0;
  fake.docs.set('platformConfig/global', config());
  vi.mocked(logger.error).mockClear();
});

describe('per-user rate limiter (D-066)', () => {
  // D-169: every callable passes through here, so a flag set wrongly by hand must not stop them.
  it.each([
    ['a string flag', { featureFlags: { companyCreation: 'false' } }],
    ['a top-level field', { companyCreation: true }],
    ['featureFlags not a map', { featureFlags: 'on' }],
  ])('a config with %s still counts the call', async (_, change) => {
    fake.docs.set('platformConfig/global', { ...config(), ...change });
    expect(await outcome(limiter().check(key))).toEqual({ code: 'allowed' });
    expect(fake.writes).toEqual([{ path: COUNTER, data: counter(1) }]);
  });

  it('counts the call in the current minute window, keyed only on the verified uid', async () => {
    expect(await outcome(limiter().check(key))).toEqual({ code: 'allowed' });
    expect(fake.writes).toEqual([{ path: COUNTER, data: counter(1) }]);
  });

  it('shares one budget across callables (the operation is not part of the key)', async () => {
    await limiter().check(key);
    await limiter().check({ ...key, operation: 'updateCompany' });
    expect(new Set(fake.writes.map((w) => w.path))).toEqual(new Set([COUNTER]));
  });

  it('allows up to the limit, then refuses with retryAfterSeconds and writes nothing', async () => {
    fake.docs.set(COUNTER, counter(2));
    expect(await outcome(limiter().check(key))).toEqual({ code: 'allowed' });
    fake.writes.length = 0;
    fake.docs.set(COUNTER, counter(3));
    expect(await outcome(limiter().check(key))).toEqual({
      code: 'RATE_LIMITED',
      details: { retryAfterSeconds: 48 },
    });
    expect(fake.writes).toEqual([]);
  });

  it('a full window is logged as reason "count" with the limit name', async () => {
    fake.docs.set(COUNTER, counter(3));
    const error = await limiter()
      .check(key)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ reason: 'count', limit: 'writesPerMinutePerUser' });
  });

  it('skips public callables (no uid): no reads, no writes', async () => {
    fake.docs.delete('platformConfig/global');
    expect(await outcome(limiter().check({ ...key, uid: null }))).toEqual({ code: 'allowed' });
    expect(fake.configGets).toBe(0);
  });

  it('treats contention (ABORTED, retries exhausted) as over the limit', async () => {
    for (const code of [10, 'aborted', 'ABORTED']) {
      fake.txError = Object.assign(new Error('Too much contention'), { code });
      expect(await outcome(limiter().check(key)), String(code)).toEqual({
        code: 'RATE_LIMITED',
        details: { retryAfterSeconds: 48 },
      });
    }
    expect(logger.error).not.toHaveBeenCalled();
    fake.txError = Object.assign(new Error('Too much contention'), { code: 10 });
    const error = await limiter()
      .check(key)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ reason: 'contention', limit: 'writesPerMinutePerUser' });
  });

  it('fails open only on infrastructure errors, logging ERROR with the requestId', async () => {
    for (const code of [14, 4, 'unavailable', 'deadline-exceeded']) {
      fake.txError = Object.assign(new Error('Firestore unavailable'), { code });
      expect(await outcome(limiter().check(key)), String(code)).toEqual({ code: 'allowed' });
    }
    expect(logger.error).toHaveBeenCalledTimes(4);
    expect(vi.mocked(logger.error).mock.calls[0]?.[1]).toMatchObject({
      requestId: 'req-1',
      operation: 'ensureProfile',
    });
  });

  it('propagates any other failure (it becomes INTERNAL in the wrapper)', async () => {
    fake.txError = Object.assign(new Error('permission denied'), { code: 7 });
    await expect(limiter().check(key)).rejects.toThrow('permission denied');
  });

  it('fails closed on a missing or malformed config', async () => {
    fake.docs.delete('platformConfig/global');
    expect((await outcome(limiter().check(key))).code).toBe('INTERNAL');
    fake.docs.set('platformConfig/global', { ...config(), rateLimits: undefined });
    expect((await outcome(limiter().check(key))).code).toBe('INTERNAL');
    expect(fake.writes).toEqual([]);
  });

  it('fails closed on a malformed counter document', async () => {
    fake.docs.set(COUNTER, { count: 'many' });
    expect((await outcome(limiter().check(key))).code).toBe('INTERNAL');
  });

  it('caches the config per instance for cacheMs (0 = always re-read)', async () => {
    const cached = limiter(60_000);
    await cached.check(key);
    await cached.check(key);
    expect(fake.configGets).toBe(1);
    const fresh = limiter(0);
    await fresh.check(key);
    await fresh.check(key);
    expect(fake.configGets).toBe(3);
  });
});

describe('classifyLimiterFailure', () => {
  it.each([
    [10, 'contention'],
    ['aborted', 'contention'],
    [14, 'infrastructure'],
    [4, 'infrastructure'],
    ['deadline-exceeded', 'infrastructure'],
    [7, 'other'],
    [undefined, 'other'],
  ])('code %s → %s', (code, expected) => {
    expect(classifyLimiterFailure({ code })).toBe(expected);
  });
});

/**
 * A stocktake against the production limit (D-083): 60 calls per user per minute, shared by
 * every callable. One adjustment is one adjustStock call; the company's entitlement is read once
 * when it opens. The window is a fixed minute, so the worst case is the most calls that fit in
 * one clock minute, whatever the start time.
 */
describe('a stocktake of 100 quick adjustments (D-083)', () => {
  const PRODUCTION_LIMIT = 60;

  async function stocktake(intervalMs: number, startMs: number) {
    for (const path of [...fake.docs.keys()]) {
      if (path.startsWith('rateLimits/')) fake.docs.delete(path);
    }
    fake.docs.set('platformConfig/global', config(PRODUCTION_LIMIT));
    let now = startMs;
    const limiterAt = createUserRateLimiter({ clock: { now: () => new Date(now) }, cacheMs: 0 });
    let refused = 0;
    const call = async (operation: string) => {
      fake.writes.length = 0;
      const result = await outcome(limiterAt.check({ operation, uid: 'ada', requestId: 'r' }));
      if (result.code === 'RATE_LIMITED') refused += 1;
      // The fake records writes; apply them so the next call sees the count.
      for (const write of fake.writes) fake.docs.set(write.path, write.data);
    };
    await call('getEntitlement');
    for (let i = 0; i < 100; i += 1) {
      await call('adjustStock');
      now += intervalMs;
    }
    return refused;
  }

  it('at one adjustment every 1.5 seconds (faster than anyone can count), none is refused', async () => {
    for (const offset of [0, 1, 500, 59_000, 59_999]) {
      expect(await stocktake(1500, NOW.getTime() - (NOW.getTime() % 60_000) + offset)).toBe(0);
    }
  });

  it('only a rate above one per second sustained over a minute is limited', async () => {
    const start = NOW.getTime() - (NOW.getTime() % 60_000);
    expect(await stocktake(1100, start)).toBe(0);
    expect(await stocktake(500, start)).toBeGreaterThan(0);
  });
});
