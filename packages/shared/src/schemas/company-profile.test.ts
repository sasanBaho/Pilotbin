import { describe, expect, it } from 'vitest';

import { updateCompanyInputSchema } from './company-profile';
import { platformConfigDocSchema } from './documents';
import { validDocs } from './test-fixtures';

const ID = '0123456789abcdef0123456789abcdef';
describe('updateCompanyInputSchema (D-058)', () => {
  const valid = { companyId: ID, expectedVersion: 1, changes: { name: 'Maple Hardware' } };

  it('accepts name and time zone (D-070)', () => {
    expect(
      updateCompanyInputSchema.safeParse({
        ...valid,
        changes: { name: 'X Co', timezone: 'UTC' },
      }).success,
    ).toBe(true);
  });

  it.each([
    ['a phone number', { phone: '+1 416 555 0100' }],
    ['a cleared phone', { phone: null }],
    ['an address', { address: { line1: '12 Main St', city: 'Toronto', country: 'CA' } }],
    ['a cleared address', { address: null }],
  ])('refuses %s: phone and address were removed (D-070)', (_label, extra) => {
    expect(
      updateCompanyInputSchema.safeParse({ ...valid, changes: { name: 'X Co', ...extra } }).success,
    ).toBe(false);
  });

  it.each([
    'companyId',
    'createdAt',
    'createdBy',
    'status',
    'planId',
    'accessMode',
    'accessModeUpdatedAt',
    'deletion',
    'settings',
    'version',
    'updatedAt',
    'subscription',
    'trialEndsAt',
    'companiesCreatedCount',
    'members',
    'role',
    'currency',
    'businessType',
  ])('rejects the forbidden field %s inside changes', (field) => {
    expect(
      updateCompanyInputSchema.safeParse({ ...valid, changes: { name: 'X Co', [field]: 'x' } })
        .success,
    ).toBe(false);
  });

  it.each([
    ['no changes', { ...valid, changes: {} }],
    ['a top-level extra key', { ...valid, role: 'manager' }],
    ['a missing expectedVersion', { companyId: ID, changes: { name: 'X Co' } }],
    ['a malformed companyId', { ...valid, companyId: '../users' }],
    ['a bad name', { ...valid, changes: { name: ' x ' } }],
    ['a name with a control character', { ...valid, changes: { name: 'Bad\u0000Name' } }],
    ['a name with a zero-width character', { ...valid, changes: { name: 'Bad\u200bName' } }],
    ['a bad time zone', { ...valid, changes: { timezone: 'Mars/Base' } }],
  ])('rejects %s', (_label, input) => {
    expect(updateCompanyInputSchema.safeParse(input).success).toBe(false);
  });
});

describe('platformConfig.repeatTrialDays (D-057)', () => {
  const config = validDocs['platformConfig/{docId}'];

  it('is required, 0–365, and not longer than trialDays', () => {
    expect(platformConfigDocSchema.safeParse(config).success).toBe(true);
    const missing = Object.fromEntries(
      Object.entries(config).filter(([key]) => key !== 'repeatTrialDays'),
    );
    expect(platformConfigDocSchema.safeParse(missing).success).toBe(false);
    for (const bad of [-1, 1.5, 366, '0']) {
      expect(platformConfigDocSchema.safeParse({ ...config, repeatTrialDays: bad }).success).toBe(
        false,
      );
    }
    expect(platformConfigDocSchema.safeParse({ ...config, repeatTrialDays: 31 }).success).toBe(
      false,
    );
    expect(platformConfigDocSchema.safeParse({ ...config, repeatTrialDays: 30 }).success).toBe(
      true,
    );
  });
});
