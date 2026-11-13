import { describe, expect, it } from 'vitest';

import { TERMS_VERSION } from '../constants/legal';
import {
  DISPLAY_NAME_MAX_LENGTH,
  ensureProfileInputSchema,
  initialDisplayName,
  TERMS_ACCEPTANCE_METHODS,
} from './profile';

describe('ensureProfileInputSchema', () => {
  it('accepts an empty object', () => {
    expect(ensureProfileInputSchema.safeParse({}).success).toBe(true);
  });

  it.each([
    ['uid', { uid: 'someone-else' }],
    ['email', { email: 'x@example.com' }],
    ['emailVerified', { emailVerified: true }],
    ['companiesCreatedCount', { companiesCreatedCount: 0 }],
    ['displayName', { displayName: 'Mallory' }],
    ['termsAcceptedAt', { termsAcceptedAt: '2020-01-01' }],
    ['termsVersion', { termsVersion: TERMS_VERSION }],
  ])('rejects client-supplied %s', (_label, input) => {
    expect(ensureProfileInputSchema.safeParse(input).success).toBe(false);
  });

  it('accepts agreement to the version in force only (D-171)', () => {
    expect(ensureProfileInputSchema.safeParse({ acceptTermsVersion: TERMS_VERSION }).success).toBe(
      true,
    );
    for (const version of ['2026-11-08', '', 'latest', true]) {
      expect(ensureProfileInputSchema.safeParse({ acceptTermsVersion: version }).success).toBe(
        false,
      );
    }
  });

  it('records how they agreed (D-190): sign-up or the screen, only with an agreement', () => {
    for (const acceptedVia of TERMS_ACCEPTANCE_METHODS) {
      expect(
        ensureProfileInputSchema.safeParse({ acceptTermsVersion: TERMS_VERSION, acceptedVia })
          .success,
      ).toBe(true);
      expect(ensureProfileInputSchema.safeParse({ acceptedVia }).success).toBe(false);
    }
    expect(TERMS_ACCEPTANCE_METHODS).toEqual(['signup', 'screen']);
    expect(
      ensureProfileInputSchema.safeParse({
        acceptTermsVersion: TERMS_VERSION,
        acceptedVia: 'email',
      }).success,
    ).toBe(false);
  });

  it('the version is an effective date', () => {
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });
});

describe('initialDisplayName', () => {
  it('uses the token name, normalized', () => {
    expect(initialDisplayName('  Ada   Lovelace ', 'ada@example.com')).toBe('Ada Lovelace');
  });

  it('falls back to the email local part when the token has no usable name', () => {
    expect(initialDisplayName(undefined, 'ada@example.com')).toBe('ada');
    expect(initialDisplayName('   ', 'ada@example.com')).toBe('ada');
    expect(initialDisplayName(42, 'ada@example.com')).toBe('ada');
  });

  it('falls back when the token name is too long', () => {
    expect(initialDisplayName('x'.repeat(DISPLAY_NAME_MAX_LENGTH + 1), 'ada@example.com')).toBe(
      'ada',
    );
  });
});
