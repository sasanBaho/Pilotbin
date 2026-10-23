import { createHash, randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { inRange, rangeForDay, ROTATION_DAYS, ROTATION_RANGES } from './rotation';

/** The integrity check's rotation (D-092): seven ranges that between them hold every ID. */
const exactlyOne = (id: string) => ROTATION_RANGES.filter((r) => inRange(id, r)).length;

describe('the seven ID ranges', () => {
  it('are seven, back to back, open at both ends', () => {
    expect(ROTATION_RANGES).toHaveLength(ROTATION_DAYS);
    expect(ROTATION_RANGES[0]?.from).toBeNull();
    expect(ROTATION_RANGES.at(-1)?.to).toBeNull();
    for (let i = 1; i < ROTATION_RANGES.length; i += 1) {
      expect(ROTATION_RANGES[i]?.from).toBe(ROTATION_RANGES[i - 1]?.to);
    }
  });

  it('every possible first character falls in exactly one range', () => {
    // Every UTF-16 code unit as a first character, followed by a typical tail.
    for (let code = 0; code <= 0xffff; code += 1) {
      const id = `${String.fromCharCode(code)}AAAAAAAAAAAAAAAAAAA`;
      expect(exactlyOne(id), `U+${code.toString(16)}`).toBe(1);
    }
    expect(exactlyOne('')).toBe(1);
  });

  it('IDs from every creation path land in exactly one range', () => {
    const context = { companyId: 'a'.repeat(32), uid: 'alice' } as unknown as CompanyContext;
    const ids = [
      // createItem: base62 from SHA-256 (D-075).
      ...Array.from({ length: 500 }, () =>
        deriveRequestDocId(context, 'item', randomBytes(16).toString('hex')),
      ),
      // Firestore auto-IDs (20 alphanumerics), seeded test IDs, and odd ones from a console.
      ...Array.from({ length: 200 }, () =>
        createHash('sha256').update(randomBytes(8)).digest('base64url').slice(0, 20),
      ),
      'itemAAAAAAAAAAAAAAA1',
      '0000000000000000000z',
      'zzzzzzzzzzzzzzzzzzzz',
      '-dash',
      '_underscore',
      'ünicode',
      '😀emoji',
    ];
    for (const id of ids) expect(exactlyOne(id), id).toBe(1);
  });

  it('createItem IDs spread over the ranges (no range is empty)', () => {
    const context = { companyId: 'b'.repeat(32), uid: 'bob' } as unknown as CompanyContext;
    const counts = new Array<number>(ROTATION_DAYS).fill(0);
    for (let i = 0; i < 7000; i += 1) {
      const id = deriveRequestDocId(context, 'item', String(i));
      const index = ROTATION_RANGES.findIndex((r) => inRange(id, r));
      counts[index] = (counts[index] ?? 0) + 1;
    }
    for (const count of counts) expect(count).toBeGreaterThan(700);
  });
});

describe('the day', () => {
  it('seven consecutive days visit all seven ranges once', () => {
    const day = 86_400_000;
    const start = Date.UTC(2026, 9, 23, 3, 15);
    const seen = Array.from({ length: 7 }, (_, i) => rangeForDay(start + i * day).index);
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(rangeForDay(start + 7 * day).index).toBe(seen[0]);
  });
});
