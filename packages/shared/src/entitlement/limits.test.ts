import { describe, expect, it } from 'vitest';

import { effectiveLimits, getLimit, isPlanLimitKey, PLAN_LIMIT_KEYS, withinLimit } from './limits';

const plan = {
  limits: {
    maxItems: 500,
    maxMembers: 10,
    maxImportRows: 5000,
    maxImportFileMb: 10,
    maxStorageMb: 1024,
    maxCustomFields: 25,
  },
};

describe('plan limits (D-061)', () => {
  it('knows exactly the plan schema limit keys', () => {
    expect([...PLAN_LIMIT_KEYS].sort()).toEqual(Object.keys(plan.limits).sort());
    expect(isPlanLimitKey('maxMembers')).toBe(true);
    expect(isPlanLimitKey('maxEverything')).toBe(false);
    expect(isPlanLimitKey(undefined)).toBe(false);
  });

  it('uses the plan value without an override', () => {
    expect(getLimit(plan, undefined, 'maxMembers')).toBe(10);
    expect(getLimit(plan, {}, 'maxItems')).toBe(500);
  });

  it('lets an override raise or lower the plan value, including to 0', () => {
    expect(getLimit(plan, { maxMembers: 25 }, 'maxMembers')).toBe(25);
    expect(getLimit(plan, { maxMembers: 3 }, 'maxMembers')).toBe(3);
    expect(getLimit(plan, { maxMembers: 0 }, 'maxMembers')).toBe(0);
  });

  it('ignores overrides for other keys', () => {
    expect(getLimit(plan, { maxItems: 1, unknownKey: 99 }, 'maxMembers')).toBe(10);
  });

  it('computes every effective limit at once', () => {
    expect(effectiveLimits(plan, { maxMembers: 2 })).toEqual({ ...plan.limits, maxMembers: 2 });
  });

  it.each([
    [10, 9, 1, true],
    [10, 10, 1, false],
    [10, 8, 2, true],
    [10, 9, 2, false],
    [0, 0, 1, false],
    [1, 0, 1, true],
  ])('withinLimit(%i, current %i, adding %i) → %s', (limit, current, adding, expected) => {
    expect(withinLimit(limit, current, adding)).toBe(expected);
  });
});
