import { describe, expect, it } from 'vitest';

import {
  boundedMetadataSchema,
  companyNameSchema,
  isValidTimeZone,
  timestampSchema,
  uidSchema,
  unitListSchema,
  unitSchema,
} from './common';
import { ts } from './test-fixtures';

describe('timestampSchema', () => {
  it('accepts Timestamp-like objects', () => {
    expect(timestampSchema.safeParse(ts()).success).toBe(true);
  });

  it.each([
    ['a Date', new Date()],
    ['epoch millis', 1_700_000_000_000],
    ['an ISO string', '2026-10-18T00:00:00Z'],
    ['a plain {seconds}', { seconds: 1, nanoseconds: 0 }],
    ['null', null],
  ])('rejects %s', (_label, value) => {
    expect(timestampSchema.safeParse(value).success).toBe(false);
  });
});

describe('uidSchema', () => {
  it('rejects values that could change a document path', () => {
    for (const bad of ['', 'a/b', '..', 'x'.repeat(129), 'a b']) {
      expect(uidSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe('companyNameSchema', () => {
  it('normalizes whitespace and NFKC', () => {
    expect(companyNameSchema.parse('  Acme   Signs ')).toBe('Acme Signs');
  });

  it('enforces 2–80 characters after normalization', () => {
    expect(companyNameSchema.safeParse('  A  ').success).toBe(false);
    expect(companyNameSchema.safeParse('x'.repeat(81)).success).toBe(false);
    expect(companyNameSchema.safeParse('Ab').success).toBe(true);
  });
});

describe('isValidTimeZone', () => {
  it.each(['America/Toronto', 'America/Montreal', 'UTC', 'Europe/London', 'Etc/GMT+5'])(
    'accepts %s',
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(true);
    },
  );

  it.each(['', 'Mars/Olympus', 'America/Toronto ', '../etc/passwd', 'x'.repeat(65), 'EST5EDT;rm'])(
    'rejects %j',
    (zone) => {
      expect(isValidTimeZone(zone)).toBe(false);
    },
  );
});

const unit = (label: string, precision = 0) => ({ label, precision });
const units = (n: number) => Array.from({ length: n }, (_, i) => unit(`u${String(i)}`));

describe('unitSchema', () => {
  it('accepts a label with a precision from 0 to 3, normalizing the label', () => {
    for (const precision of [0, 1, 2, 3]) {
      expect(unitSchema.safeParse(unit('kg', precision)).success, String(precision)).toBe(true);
    }
    expect(unitSchema.parse(unit('  sq   ft ', 2))).toEqual(unit('sq ft', 2));
  });

  it.each([
    ['a negative precision', unit('kg', -1)],
    ['a precision above 3', unit('kg', 4)],
    ['a fractional precision', unit('kg', 1.5)],
    ['a precision given as a string', { label: 'kg', precision: '2' }],
    ['a missing precision', { label: 'kg' }],
    ['a missing label', { precision: 0 }],
    ['an empty label', unit('   ')],
    ['a label over 40 characters', unit('x'.repeat(41))],
    ['a bare string (the old shape)', 'kg'],
    ['an extra key', { ...unit('kg'), group: 'Weight' }],
  ])('rejects %s', (_label, value) => {
    expect(unitSchema.safeParse(value).success).toBe(false);
  });
});

describe('unit labels are export-safe (D-067, FR-LIFE-05)', () => {
  it.each([
    ['=', '=SUM(A1)'],
    ['+', '+1 box'],
    ['-', '-each'],
    ['@', '@cmd'],
    ['a full-width ＝ (NFKC)', '＝HYPERLINK("x")'],
    ['a full-width ＋ (NFKC)', '＋box'],
    ['leading spaces before =', '   =1+1'],
  ])('rejects a label starting with %s', (_l, label) => {
    expect(unitSchema.safeParse(unit(label)).success).toBe(false);
  });

  it.each([
    ['a NUL', 'kg\u0000'],
    ['a zero-width space', 'k\u200bg'],
    ['a right-to-left override', '\u202ekg'],
    ['a bell', 'box\u0007'],
  ])('rejects %s', (_l, label) => {
    expect(unitSchema.safeParse(unit(label)).success).toBe(false);
  });

  it('allows the symbols inside a label', () => {
    for (const label of ['m²', 'kg-net', 'box (12)', 'a+b', 'unit@site', '1/2 in']) {
      expect(unitSchema.safeParse(unit(label)).success, label).toBe(true);
    }
  });
});

describe('unitListSchema', () => {
  it('accepts 1 to 100 units', () => {
    expect(unitListSchema.safeParse(units(1)).success).toBe(true);
    expect(unitListSchema.safeParse(units(100)).success).toBe(true);
  });

  it('rejects an empty list and more than 100 units', () => {
    expect(unitListSchema.safeParse([]).success).toBe(false);
    expect(unitListSchema.safeParse(units(101)).success).toBe(false);
  });

  it('rejects labels that repeat ignoring case, even with different precisions', () => {
    expect(unitListSchema.safeParse([unit('Roll'), unit('roll', 2)]).success).toBe(false);
    expect(unitListSchema.safeParse([unit('L', 2), unit('l', 2)]).success).toBe(false);
  });

  it('compares labels after normalization', () => {
    expect(unitListSchema.safeParse([unit('sq ft', 2), unit(' sq  ft', 2)]).success).toBe(false);
  });

  it('allows distinct labels that only share a prefix', () => {
    expect(unitListSchema.safeParse([unit('m', 2), unit('mm'), unit('ml')]).success).toBe(true);
  });

  it('rejects the old string-array shape', () => {
    expect(unitListSchema.safeParse(['each', 'box']).success).toBe(false);
  });
});

describe('boundedMetadataSchema', () => {
  it('accepts a small flat record', () => {
    expect(boundedMetadataSchema.safeParse({ from: 'employee', to: 'manager', n: 1 }).success).toBe(
      true,
    );
  });

  it.each([
    ['nested objects', { nested: { a: 1 } }],
    ['arrays', { list: [1, 2] }],
    ['long strings', { note: 'x'.repeat(501) }],
    ['odd keys', { 'a.b': 1 }],
    [
      'more than 20 keys',
      Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${String(i)}`, i])),
    ],
    ['non-finite numbers', { n: Number.POSITIVE_INFINITY }],
  ])('rejects %s', (_label, value) => {
    expect(boundedMetadataSchema.safeParse(value).success).toBe(false);
  });
});
