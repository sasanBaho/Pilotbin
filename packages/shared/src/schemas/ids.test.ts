import { describe, expect, it } from 'vitest';

import { isCompanyId } from './ids';

const VALID = '0123456789abcdef0123456789abcdef';

describe('isCompanyId', () => {
  it('accepts 32 lowercase hex characters', () => {
    expect(isCompanyId(VALID)).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['too short', VALID.slice(1)],
    ['too long', `${VALID}0`],
    ['uppercase', VALID.toUpperCase()],
    ['non-hex', `${VALID.slice(1)}g`],
    ['path traversal', '../companies/x'],
    ['slash', `${VALID.slice(1)}/`],
    ['whitespace', ` ${VALID.slice(1)}`],
    ['encoded', '%30123456789abcdef0123456789abcde'],
  ])('rejects %s', (_label, value) => {
    expect(isCompanyId(value)).toBe(false);
  });

  it('rejects non-strings', () => {
    expect(isCompanyId(42)).toBe(false);
    expect(isCompanyId(null)).toBe(false);
    expect(isCompanyId(undefined)).toBe(false);
  });
});
