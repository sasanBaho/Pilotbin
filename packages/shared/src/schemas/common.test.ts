import { describe, expect, it } from 'vitest';

import {
  boundedMetadataSchema,
  companyNameSchema,
  isValidTimeZone,
  timestampSchema,
  uidSchema,
  unitListSchema,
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

describe('unitListSchema', () => {
  it('rejects duplicates ignoring case, empty lists, and more than 50 units', () => {
    expect(unitListSchema.safeParse(['Roll', 'roll']).success).toBe(false);
    expect(unitListSchema.safeParse([]).success).toBe(false);
    expect(
      unitListSchema.safeParse(Array.from({ length: 51 }, (_, i) => `u${String(i)}`)).success,
    ).toBe(false);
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
