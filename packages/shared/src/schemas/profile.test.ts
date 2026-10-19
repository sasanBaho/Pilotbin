import { describe, expect, it } from 'vitest';

import { DISPLAY_NAME_MAX_LENGTH, ensureProfileInputSchema, initialDisplayName } from './profile';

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
  ])('rejects client-supplied %s', (_label, input) => {
    expect(ensureProfileInputSchema.safeParse(input).success).toBe(false);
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
