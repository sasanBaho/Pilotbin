import { describe, expect, it } from 'vitest';

import { LABEL_FORMATS, labelsPerPage, pageSlots, slotCorner } from './label-formats';

const sheet = LABEL_FORMATS.avery5160;
const single = LABEL_FORMATS.single2x1;

describe('Avery 5160 geometry (D-179 §5)', () => {
  it('Letter, 30 labels of 2⅝ × 1 in', () => {
    expect([sheet.pageWidth, sheet.pageHeight]).toEqual([612, 792]);
    expect(labelsPerPage(sheet)).toBe(30);
    expect([sheet.labelWidth, sheet.labelHeight]).toEqual([189, 72]);
  });

  it('the first label at 3/16 in from the left and ½ in from the top; the last ½ in from the bottom', () => {
    expect(slotCorner(sheet, 0)).toEqual({ x: 13.5, y: 756 });
    const last = slotCorner(sheet, 29);
    expect(last.x + sheet.labelWidth).toBeCloseTo(612 - 13.5);
    expect(last.y - sheet.labelHeight).toBeCloseTo(36);
  });

  it('labels never overlap and stay on the page', () => {
    for (let slot = 0; slot < 30; slot += 1) {
      const { x, y } = slotCorner(sheet, slot);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + sheet.labelWidth).toBeLessThanOrEqual(sheet.pageWidth);
      expect(y).toBeLessThanOrEqual(sheet.pageHeight);
      expect(y - sheet.labelHeight).toBeGreaterThanOrEqual(0);
      if (slot % 3 !== 2) {
        expect(slotCorner(sheet, slot + 1).x).toBeGreaterThanOrEqual(x + sheet.labelWidth);
      }
    }
  });

  it('a single label is the whole 2 × 1 in page', () => {
    expect(slotCorner(single, 0)).toEqual({ x: 0, y: 72 });
    expect([single.pageWidth, single.pageHeight]).toEqual([144, 72]);
  });
});

describe('pageSlots', () => {
  it('31 labels: a full sheet, then one', () => {
    const pages = pageSlots(sheet, 31);
    expect(pages.map((p) => p.length)).toEqual([30, 1]);
    expect(pages[1]).toEqual([0]);
  });

  it('starting at label 29 on a part-used sheet', () => {
    expect(pageSlots(sheet, 4, 29)).toEqual([
      [28, 29],
      [0, 1],
    ]);
  });

  it('out-of-range starts are clamped', () => {
    expect(pageSlots(sheet, 1, 0)).toEqual([[0]]);
    expect(pageSlots(sheet, 1, 99)).toEqual([[29]]);
  });

  it('single labels: one per page; nothing for nothing', () => {
    expect(pageSlots(single, 3)).toEqual([[0], [0], [0]]);
    expect(pageSlots(sheet, 0)).toEqual([]);
  });
});
