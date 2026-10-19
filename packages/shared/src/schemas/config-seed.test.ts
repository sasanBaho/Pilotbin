import { describe, expect, it } from 'vitest';

import seed from '../../../../scripts/seed/config.json' with { type: 'json' };
import { planDocSchema, platformConfigDocSchema, TRIAL_PLAN_ID } from './documents';
import { ts } from './test-fixtures';

/** The seed script adds these two fields when it writes (scripts/seed-config.mjs). */
const written = (values: object) => ({ ...values, updatedAt: ts(), updatedBy: 'seed-config' });

describe('config seed fixture (D-031)', () => {
  it('seeds exactly platformConfig/global and the trial plan', () => {
    expect(Object.keys(seed).sort()).toEqual(['plans/' + TRIAL_PLAN_ID, 'platformConfig/global']);
  });

  it('platformConfig/global satisfies the server schema (fails closed otherwise)', () => {
    expect(platformConfigDocSchema.parse(written(seed['platformConfig/global']))).toMatchObject({
      trialDays: 30,
      maxCompaniesPerUser: 5,
    });
  });

  it('plans/trial satisfies the plan schema and is active', () => {
    expect(planDocSchema.parse(written(seed['plans/trial'])).active).toBe(true);
  });
});
