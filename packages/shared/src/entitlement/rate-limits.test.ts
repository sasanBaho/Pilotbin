import { describe, expect, it } from 'vitest';

import { platformConfigDocSchema } from '../schemas/documents';
import { validDocs } from '../schemas/test-fixtures';
import {
  RATE_LIMIT_COUNTER_ID_PATTERN,
  RATE_LIMITS,
  rateLimitCounterDocSchema,
  rateLimitCounterId,
  rateLimitSubject,
  retryAfterSeconds,
  windowIndex,
} from './rate-limits';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const T = Date.UTC(2026, 9, 20, 14, 37, 12, 345); // 2026-10-20T14:37:12.345Z

describe('rate-limit windows (D-066)', () => {
  it('uses fixed UTC-aligned windows of a minute, an hour and a day', () => {
    expect(RATE_LIMITS.writesPerMinutePerUser.windowMs).toBe(MINUTE);
    expect(RATE_LIMITS.companyCreationsPerHourPerUser.windowMs).toBe(HOUR);
    expect(RATE_LIMITS.invitesPerDayPerCompany.windowMs).toBe(DAY);
    expect(windowIndex(T, MINUTE) * MINUTE).toBe(Date.UTC(2026, 9, 20, 14, 37));
    expect(windowIndex(T, HOUR) * HOUR).toBe(Date.UTC(2026, 9, 20, 14));
    expect(windowIndex(T, DAY) * DAY).toBe(Date.UTC(2026, 9, 20));
  });

  it('starts a new window exactly at the boundary', () => {
    const boundary = Date.UTC(2026, 9, 20, 14, 38);
    expect(windowIndex(boundary - 1, MINUTE)).toBe(windowIndex(T, MINUTE));
    expect(windowIndex(boundary, MINUTE)).toBe(windowIndex(T, MINUTE) + 1);
  });

  it.each([
    [T, MINUTE, 48],
    [Date.UTC(2026, 9, 20, 14, 38) - 1, MINUTE, 1],
    [Date.UTC(2026, 9, 20, 14, 38), MINUTE, 60],
    [T, HOUR, 22 * 60 + 48],
    [Date.UTC(2026, 9, 20, 23, 59, 59, 900), DAY, 1],
  ])('retryAfterSeconds(%i, %i) = %i (rounded up, at least 1)', (now, windowMs, expected) => {
    expect(retryAfterSeconds(now, windowMs)).toBe(expected);
  });
});

describe('rate-limit counters', () => {
  it('builds subjects only from a valid uid or company ID', () => {
    expect(rateLimitSubject('user', 'Xq3vR9pLmT2wKs8NcY4b')).toBe('u:Xq3vR9pLmT2wKs8NcY4b');
    expect(rateLimitSubject('company', 'a'.repeat(32))).toBe(`c:${'a'.repeat(32)}`);
    for (const [kind, id] of [
      ['user', 'a/b'],
      ['user', ''],
      ['company', 'acme'],
      ['company', 'A'.repeat(32)],
    ] as const) {
      expect(() => rateLimitSubject(kind, id), `${kind} ${id}`).toThrow();
    }
  });

  it('keys the counter on limit, subject and window only (no operation: one shared budget)', () => {
    const id = rateLimitCounterId('writesPerMinutePerUser', 'u:ada', windowIndex(T, MINUTE));
    expect(id).toBe(`writesPerMinutePerUser:u:ada:${String(windowIndex(T, MINUTE))}`);
    expect(id).toMatch(RATE_LIMIT_COUNTER_ID_PATTERN);
    expect(id).not.toContain('/');
  });

  it('has a strict counter document schema', () => {
    const ts = { seconds: 1, nanoseconds: 0, toMillis: () => 1000 };
    const counter = {
      limit: 'writesPerMinutePerUser',
      subject: 'u:ada',
      windowStart: ts,
      count: 3,
      expiresAt: ts,
    };
    expect(rateLimitCounterDocSchema.safeParse(counter).success).toBe(true);
    expect(rateLimitCounterDocSchema.safeParse({ ...counter, operation: 'x' }).success).toBe(false);
    expect(rateLimitCounterDocSchema.safeParse({ ...counter, limit: 'other' }).success).toBe(false);
    expect(rateLimitCounterDocSchema.safeParse({ ...counter, count: -1 }).success).toBe(false);
  });

  it('platformConfig now requires rateLimits (missing → the config is invalid, fail closed)', () => {
    const config = validDocs['platformConfig/{docId}'];
    expect(platformConfigDocSchema.safeParse(config).success).toBe(true);
    const without = Object.fromEntries(
      Object.entries(config).filter(([key]) => key !== 'rateLimits'),
    );
    expect(platformConfigDocSchema.safeParse(without).success).toBe(false);
  });
});
