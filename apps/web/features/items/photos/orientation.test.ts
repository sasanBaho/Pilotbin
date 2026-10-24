import { describe, expect, it } from 'vitest';

import { ORIENTATION_PROBE_BASE64 } from './orientation-probe';
import {
  fitWithin,
  readJpegOrientation,
  swapsSides,
  uprightTransform,
  type Orientation,
} from './orientation';

/** Orientation (D-094): reading the Exif tag, and the canvas transform that applies it. */
const probe = Uint8Array.from(atob(ORIENTATION_PROBE_BASE64), (c) => c.charCodeAt(0));

/** A minimal JPEG start with one Exif segment holding Orientation, in either byte order. */
function exifJpeg(orientation: number, little: boolean): Uint8Array {
  const u16 = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number) =>
    little ? [n & 0xff, (n >> 8) & 0xff, 0, 0] : [0, 0, (n >> 8) & 0xff, n & 0xff];
  const tiff = [
    ...(little ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(1),
    ...u16(0x0112),
    ...u16(3),
    ...u32(1),
    ...u16(orientation),
    0,
    0,
    ...u32(0),
  ];
  const body = [...new TextEncoder().encode('Exif\u0000\u0000'), ...tiff];
  const length = body.length + 2;
  return new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe1,
    length >> 8,
    length & 0xff,
    ...body,
    0xff,
    0xda,
    0,
    2,
  ]);
}

describe('readJpegOrientation', () => {
  it('reads the probe photo’s tag (6) after its JFIF segment', () => {
    expect(readJpegOrientation(probe)).toBe(6);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('reads %i in both byte orders', (o) => {
    expect(readJpegOrientation(exifJpeg(o, false))).toBe(o);
    expect(readJpegOrientation(exifJpeg(o, true))).toBe(o);
  });

  it('upright (1) when there is no tag, a bad value, a cut-off file, or not a JPEG', () => {
    expect(readJpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2]))).toBe(1);
    expect(readJpegOrientation(exifJpeg(9, false))).toBe(1);
    expect(readJpegOrientation(exifJpeg(0, true))).toBe(1);
    expect(readJpegOrientation(exifJpeg(6, false).subarray(0, 20))).toBe(1);
    expect(readJpegOrientation(new TextEncoder().encode('\u0089PNG\r\n'))).toBe(1);
    expect(readJpegOrientation(new Uint8Array(0))).toBe(1);
  });
});

/** Where a point of the stored picture lands on the canvas. */
function apply(m: readonly number[], x: number, y: number): [number, number] {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = m;
  return [a * x + c * y + e, b * x + d * y + f];
}

/**
 * Each orientation, as the Exif standard defines it: where the stored picture's top-left and
 * top-right corners must end up on the upright canvas (W × H stored; the canvas is H × W when
 * the sides swap).
 */
const W = 40;
const H = 30;
const EXPECTED: Record<Orientation, { topLeft: [number, number]; topRight: [number, number] }> = {
  1: { topLeft: [0, 0], topRight: [W, 0] },
  2: { topLeft: [W, 0], topRight: [0, 0] }, // mirrored
  3: { topLeft: [W, H], topRight: [0, H] }, // turned 180°
  4: { topLeft: [0, H], topRight: [W, H] }, // flipped
  5: { topLeft: [0, 0], topRight: [0, W] }, // transposed
  6: { topLeft: [H, 0], topRight: [H, W] }, // turned 90° clockwise: the top becomes the right
  7: { topLeft: [H, W], topRight: [H, 0] }, // transverse
  8: { topLeft: [0, W], topRight: [0, 0] }, // turned 90° anticlockwise: the top becomes the left
};

describe('uprightTransform', () => {
  it.each(Object.entries(EXPECTED))('orientation %s', (key, expected) => {
    const o = Number(key) as Orientation;
    const m = uprightTransform(o, W, H);
    expect(apply(m, 0, 0)).toEqual(expected.topLeft);
    expect(apply(m, W, 0)).toEqual(expected.topRight);
    // Every corner lands inside the canvas, whose sides swap for 5–8.
    const [cw, ch] = swapsSides(o) ? [H, W] : [W, H];
    for (const [x, y] of [
      [0, 0],
      [W, 0],
      [0, H],
      [W, H],
    ] as const) {
      const [px, py] = apply(m, x, y);
      expect(px >= 0 && px <= cw && py >= 0 && py <= ch, `${String(x)},${String(y)}`).toBe(true);
    }
  });

  it('the probe (orientation 6): its left half (red) ends on top', () => {
    const m = uprightTransform(6, 16, 8);
    // A point in the stored left half, near the middle row, lands in the top half of 8 × 16.
    const [, y] = apply(m, 2, 4);
    expect(y).toBeLessThan(8);
  });
});

describe('fitWithin', () => {
  it('scales the long side down to the limit, keeping the shape', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3000, 4000, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(1600, 1200, 320)).toEqual({ width: 320, height: 240 });
  });

  it('never enlarges, and never rounds a side to 0', () => {
    expect(fitWithin(64, 48, 1600)).toEqual({ width: 64, height: 48 });
    expect(fitWithin(10_000, 3, 320)).toEqual({ width: 320, height: 1 });
  });
});
