import { describe, expect, it } from 'vitest';

import {
  companyDocSchema,
  hoursToDays,
  legacyCompanyFields,
  upgradeLegacyCompany,
} from './documents';
import { validDocs } from './test-fixtures';

/**
 * The D-070 transition shim: a stored company in the old shape (follow-up in hours, phone,
 * address) still reads as a valid company in the new shape, without anything being written.
 * Removed with the shim once pilotbin-dev is migrated.
 */
const current = validDocs['companies/{cid}'];
const oldShape = {
  ...current,
  settings: {
    ...current.settings,
    followUp: { minHoursBeforeFirst: 36, minHoursBetween: 24, maxPerRequest: 5 },
  },
  phone: '+1 416 555 0100',
  address: { line1: '12 Main St', city: 'Toronto', country: 'CA' },
};

describe('hoursToDays: rounds up, never below 1 or above 30', () => {
  it.each([
    [1, 1],
    [23, 1],
    [24, 1],
    [25, 2],
    [36, 2],
    [48, 2],
    [49, 3],
    [719, 30],
    [720, 30],
    [721, 30],
    [100_000, 30],
    [0, 1],
    [-5, 1],
  ])('%i hours → %i days', (hours, days) => {
    expect(hoursToDays(hours)).toBe(days);
  });

  it('leaves anything that is not a number alone (the strict schema then refuses it)', () => {
    expect(hoursToDays('24')).toBe('24');
    expect(hoursToDays(Number.NaN)).toBeNaN();
  });
});

describe('legacyCompanyFields', () => {
  it('names each old field present, and nothing for the new shape', () => {
    expect(legacyCompanyFields(oldShape)).toEqual(['followUp', 'phone', 'address']);
    expect(legacyCompanyFields({ ...oldShape, phone: undefined, address: undefined })).toEqual([
      'followUp',
      'phone',
      'address',
    ]);
    expect(legacyCompanyFields(current)).toEqual([]);
    expect(legacyCompanyFields({ ...current, phone: '1' })).toEqual(['phone']);
    expect(legacyCompanyFields(null)).toEqual([]);
    expect(legacyCompanyFields([])).toEqual([]);
  });
});

describe('the tolerant read (companyDocSchema)', () => {
  it('reads an old-shape company as the new shape: days rounded up, no phone or address', () => {
    const parsed = companyDocSchema.parse(oldShape);
    expect(parsed.settings.followUp).toEqual({
      minDaysBeforeFirst: 2,
      minDaysBetween: 1,
      maxPerRequest: 5,
    });
    expect(parsed).not.toHaveProperty('phone');
    expect(parsed).not.toHaveProperty('address');
  });

  it('never changes its input', () => {
    const input = {
      ...oldShape,
      settings: { ...oldShape.settings, followUp: { ...oldShape.settings.followUp } },
      address: { ...oldShape.address },
    };
    const before = JSON.stringify(input);
    upgradeLegacyCompany(input);
    companyDocSchema.parse(input);
    expect(JSON.stringify(input)).toBe(before);
  });

  it('a new-shape company passes through as it is', () => {
    expect(upgradeLegacyCompany(current)).toBe(current);
    expect(companyDocSchema.parse(current)).toEqual(current);
  });

  it('a document mixing old and new follow-up keys is not converted, and is refused', () => {
    const mixed = {
      ...current,
      settings: {
        ...current.settings,
        followUp: { minHoursBeforeFirst: 24, minDaysBetween: 1, maxPerRequest: 5 },
      },
    };
    expect(companyDocSchema.safeParse(mixed).success).toBe(false);
    // Not an old-shape company either: the migration leaves it out entirely.
    expect(legacyCompanyFields(mixed)).toEqual([]);
  });

  it('still refuses anything else that is wrong', () => {
    expect(companyDocSchema.safeParse({ ...oldShape, injected: true }).success).toBe(false);
    expect(companyDocSchema.safeParse({ ...oldShape, name: '' }).success).toBe(false);
    expect(
      companyDocSchema.safeParse({
        ...oldShape,
        settings: {
          ...oldShape.settings,
          followUp: { minHoursBeforeFirst: 'x', minHoursBetween: 24, maxPerRequest: 5 },
        },
      }).success,
    ).toBe(false);
  });
});
