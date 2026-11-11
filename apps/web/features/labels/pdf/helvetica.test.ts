import { describe, expect, it } from 'vitest';

import { codeWidth, ELLIPSIS_CODE, textWidth, toWinAnsi } from './helvetica';

/** Character codes of an ASCII string. */
const codes = (text: string) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));

describe('WinAnsi text for the standard fonts (D-179 §5.1)', () => {
  it('ASCII as itself', () => {
    expect(toWinAnsi('Ink 700ml')).toEqual(codes('Ink 700ml'));
  });

  it('French and Western European letters print', () => {
    expect(toWinAnsi('Crème brûlée')).toEqual([
      0x43, 0x72, 0xe8, 0x6d, 0x65, 0x20, 0x62, 0x72, 0xfb, 0x6c, 0xe9, 0x65,
    ]);
    expect(toWinAnsi('Œuvre — 5 €')).toEqual([
      0x8c, 0x75, 0x76, 0x72, 0x65, 0x20, 0x97, 0x20, 0x35, 0x20, 0x80,
    ]);
  });

  it('a decomposed accent is composed first', () => {
    expect(toWinAnsi('é')).toEqual([0xe9]);
  });

  it('anything else is "?", and every kind of space a space', () => {
    expect(toWinAnsi('墨水')).toEqual([0x3f, 0x3f]);
    expect(toWinAnsi('🙂')).toEqual([0x3f]);
    expect(toWinAnsi('a\tb c\nd')).toEqual([0x61, 0x20, 0x62, 0x20, 0x63, 0x20, 0x64]);
    expect(toWinAnsi('\u0007‮')).toEqual([0x3f, 0x3f]);
  });
});

describe('widths', () => {
  it('Adobe’s Helvetica metrics', () => {
    // H e l l o = 722 + 556 + 222 + 222 + 556
    expect(textWidth(toWinAnsi('Hello'), 'regular', 1000)).toBe(2278);
    // Bold: 722 + 556 + 278 + 278 + 611
    expect(textWidth(toWinAnsi('Hello'), 'bold', 1000)).toBe(2445);
    expect(textWidth(toWinAnsi('Hello'), 'regular', 10)).toBeCloseTo(22.78);
  });

  it('an accented letter is its base letter’s width; the ellipsis 1000', () => {
    expect(codeWidth(0xe9, 'regular')).toBe(codeWidth(0x65, 'regular'));
    expect(codeWidth(0xc7, 'bold')).toBe(codeWidth(0x43, 'bold'));
    expect(codeWidth(ELLIPSIS_CODE, 'regular')).toBe(1000);
  });

  it('anything without a known width counts as the widest glyph, so lines only come out shorter', () => {
    expect(codeWidth(0x3f, 'regular')).toBe(556);
    expect(codeWidth(0xb6, 'regular')).toBe(1015);
  });
});
