import { describe, expect, it } from 'vitest';

import seed from '../../../../scripts/seed/config.json' with { type: 'json' };
import { planDocSchema, platformConfigDocSchema, TRIAL_PLAN_ID } from './documents';
import { ts } from './test-fixtures';

/** The seed script adds these two fields when it writes (scripts/seed-config.mjs). */
const written = (values: object) => ({ ...values, updatedAt: ts(), updatedBy: 'seed-config' });

describe('config seed fixture (D-031)', () => {
  it('seeds platformConfig/global, the trial plan and two placeholder plans (D-061)', () => {
    expect(Object.keys(seed).sort()).toEqual(
      ['plans/business', 'plans/starter', 'plans/' + TRIAL_PLAN_ID, 'platformConfig/global'].sort(),
    );
  });

  it('the placeholder plans are valid and inactive (not offered), the trial plan is active', () => {
    for (const path of ['plans/starter', 'plans/business'] as const) {
      expect(planDocSchema.parse(written(seed[path])).active, path).toBe(false);
    }
  });

  it('seeds the Phase 2 config values decided in D-062 to D-065', () => {
    expect(platformConfigDocSchema.parse(written(seed['platformConfig/global']))).toMatchObject({
      rateLimits: {
        writesPerMinutePerUser: 60,
        companyCreationsPerHourPerUser: 5,
        invitesPerDayPerCompany: 20,
      },
      inviteExpiryDays: 7,
      recentSignInMinutes: 5,
      trialBannerDays: 7,
    });
  });

  it('rejects out-of-range or unknown Phase 2 config values', () => {
    const base = written(seed['platformConfig/global']);
    for (const bad of [
      { inviteExpiryDays: 0 },
      { inviteExpiryDays: 31 },
      { recentSignInMinutes: 0 },
      { trialBannerDays: -1 },
      { rateLimits: { ...seed['platformConfig/global'].rateLimits, writesPerMinutePerUser: 0 } },
      { rateLimits: { ...seed['platformConfig/global'].rateLimits, extra: 1 } },
    ]) {
      expect(
        platformConfigDocSchema.safeParse({ ...base, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
    }
  });

  it('platformConfig/global satisfies the server schema (fails closed otherwise)', () => {
    expect(platformConfigDocSchema.parse(written(seed['platformConfig/global']))).toMatchObject({
      trialDays: 30,
      maxCompaniesPerUser: 5,
    });
  });

  it('opens company creation for the emulator, the tests and dev (D-169; prod is set by hand)', () => {
    expect(seed['platformConfig/global'].featureFlags).toEqual({ companyCreation: true });
  });

  it('plans/trial satisfies the plan schema and is active', () => {
    expect(planDocSchema.parse(written(seed['plans/trial'])).active).toBe(true);
  });
});
