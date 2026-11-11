import { describe, expect, it } from 'vitest';

import { fitLines } from './label-text';
import { ELLIPSIS_CODE, textWidth } from './pdf/helvetica';

const text = (lines: number[][]) =>
  lines.map((line) =>
    line.map((c) => (c === ELLIPSIS_CODE ? '…' : String.fromCharCode(c))).join(''),
  );

describe('fitLines (D-179 §5)', () => {
  it('a short name is one line', () => {
    expect(text(fitLines('Black ink', 'bold', 9, 100, 2))).toEqual(['Black ink']);
  });

  it('wraps at spaces, then ends with "…" when it still doesn’t fit', () => {
    const lines = text(
      fitLines('Black ink cartridge 700 ml for the large printer', 'bold', 9, 90, 2),
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Black ink cartridge');
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(lines[1]?.endsWith(' …')).toBe(false);
  });

  it('every line fits its width, the ellipsis included', () => {
    for (const width of [40, 60, 80, 114, 200]) {
      for (const line of fitLines(
        'Black ink cartridge 700 ml for the large printer',
        'bold',
        9,
        width,
        2,
      )) {
        expect(textWidth(line, 'bold', 9)).toBeLessThanOrEqual(width);
      }
      for (const line of fitLines(
        'Supercalifragilisticexpialidocious-label-stock',
        'regular',
        8,
        width,
        3,
      )) {
        expect(textWidth(line, 'regular', 8)).toBeLessThanOrEqual(width);
      }
    }
  });

  it('a word too long for a line is split inside it', () => {
    const lines = text(fitLines('ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'bold', 9, 50, 3));
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('').replace('…', '')).toBe(
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0, lines.join('').replace('…', '').length),
    );
  });

  it('exactly enough lines: no ellipsis', () => {
    const lines = text(fitLines('One two', 'regular', 9, 25, 2));
    expect(lines).toEqual(['One', 'two']);
  });

  it('spaces collapse and trim; non-Latin prints as "?"', () => {
    expect(text(fitLines('  Ink \n\t blue ', 'regular', 9, 200, 2))).toEqual(['Ink blue']);
    expect(text(fitLines('墨水 ink', 'regular', 9, 200, 2))).toEqual(['?? ink']);
  });
});
