import { describe, expect, it } from 'vitest';

import {
  companyAddressSchema,
  companyPhoneSchema,
  updateCompanyInputSchema,
} from './company-profile';
import { platformConfigDocSchema } from './documents';
import { validDocs } from './test-fixtures';

const ID = '0123456789abcdef0123456789abcdef';
const ADDRESS = {
  line1: '12 Main St',
  city: 'Toronto',
  region: 'ON',
  postalCode: 'M5V 2T6',
  country: 'ca',
};

describe('companyPhoneSchema', () => {
  it.each([
    '+1 416-555-0100',
    '(416) 555 0100',
    '416.555.0100',
    '+1 416 555 0100 ext. 12',
    '555 0100 x7',
  ])('accepts %s', (phone) => {
    expect(companyPhoneSchema.safeParse(phone).success).toBe(true);
  });

  it('trims and collapses whitespace', () => {
    expect(companyPhoneSchema.parse('  +1  416 555 0100 ')).toBe('+1 416 555 0100');
  });

  it.each([
    ['letters', 'call me'],
    ['too short', '12'],
    ['too long', '1'.repeat(31)],
    ['a control character', '416\u0000555'],
    ['markup', '<b>416</b>'],
  ])('rejects %s', (_label, phone) => {
    expect(companyPhoneSchema.safeParse(phone).success).toBe(false);
  });
});

describe('companyAddressSchema', () => {
  it('trims every field and upper-cases the country', () => {
    expect(
      companyAddressSchema.parse({ ...ADDRESS, line1: '  12   Main St ', city: ' Toronto ' }),
    ).toEqual({ ...ADDRESS, country: 'CA' });
  });

  it.each([
    ['an unknown key', { ...ADDRESS, geo: '1,2' }],
    ['a missing city', { ...ADDRESS, city: '   ' }],
    ['a long line', { ...ADDRESS, line1: 'x'.repeat(101) }],
    ['a bad country', { ...ADDRESS, country: 'Canada' }],
    ['a bad postal code', { ...ADDRESS, postalCode: 'M5V/2T6' }],
    ['a zero-width character', { ...ADDRESS, city: 'Tor​onto' }],
  ])('rejects %s', (_label, address) => {
    expect(companyAddressSchema.safeParse(address).success).toBe(false);
  });
});

describe('updateCompanyInputSchema (D-058)', () => {
  const valid = { companyId: ID, expectedVersion: 1, changes: { name: 'Maple Hardware' } };

  it('accepts the editable fields and null to clear phone or address', () => {
    expect(
      updateCompanyInputSchema.safeParse({
        ...valid,
        changes: { name: 'X Co', timezone: 'UTC', phone: null, address: null },
      }).success,
    ).toBe(true);
    expect(
      updateCompanyInputSchema.safeParse({ ...valid, changes: { address: ADDRESS } }).success,
    ).toBe(true);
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
