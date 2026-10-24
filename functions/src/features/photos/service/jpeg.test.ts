import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE, THUMB_MAX_SIDE } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  BAD_FILES,
  BASE_JPEG,
  GPS_JPEG,
  segmentAt,
  withComment,
  withSize,
} from '../testdata/fixtures.testkit';
import { checkJpeg } from './jpeg';

/** The server's photo check (D-094): what it accepts, what it strips, what it refuses. */
const PHOTO = { maxBytes: PHOTO_MAX_BYTES, maxSide: PHOTO_MAX_SIDE };
const ascii = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

function accepted(file: Uint8Array, limits = PHOTO) {
  const result = checkJpeg(file, limits);
  if (!result.ok) throw new Error(`refused: ${result.problem}`);
  return result;
}

describe('a JPEG the browser wrote', () => {
  it('is accepted with its size from the frame header', () => {
    expect(accepted(BASE_JPEG)).toMatchObject({ width: 64, height: 48 });
  });

  it('loses its metadata segments, keeps everything decoding needs, and checks again', () => {
    const { bytes } = accepted(BASE_JPEG);
    // sips wrote Exif (APP1) and Photoshop (APP13) segments; both are gone.
    expect(segmentAt(BASE_JPEG, 0xe1)).toBeGreaterThan(0);
    expect(segmentAt(BASE_JPEG, 0xed)).toBeGreaterThan(0);
    expect(segmentAt(bytes, 0xe1)).toBe(-1);
    expect(segmentAt(bytes, 0xed)).toBe(-1);
    for (const marker of [0xe0, 0xdb, 0xc4, 0xc0, 0xdd, 0xda]) {
      expect(segmentAt(bytes, marker), marker.toString(16)).toBeGreaterThan(0);
    }
    expect(Array.from(bytes.subarray(-2))).toEqual([0xff, 0xd9]);
    // The output is itself a clean JPEG, unchanged by a second pass.
    expect(accepted(bytes).bytes).toEqual(bytes);
  });
});

describe('GPS data (owner, D-094: tested with a file that carries a location)', () => {
  it('the fixture really carries GPS tags', () => {
    expect(ascii(GPS_JPEG)).toContain('Exif\u0000\u0000MM');
    // GPSInfo (0x8825) in IFD0, and the latitude's degrees and minutes (43/1, 39/1).
    expect(ascii(GPS_JPEG)).toContain('\u0088%');
    expect(ascii(GPS_JPEG)).toContain('\u0000\u0000\u0000+\u0000\u0000\u0000\u0001');
  });

  it('is stripped: the output has no Exif, no GPS tag and no coordinates', () => {
    const { bytes } = accepted(GPS_JPEG);
    expect(ascii(bytes)).not.toContain('Exif');
    expect(ascii(bytes)).not.toContain('\u0088%');
    expect(ascii(bytes)).not.toContain('\u0000\u0000\u0000+\u0000\u0000\u0000\u0001');
    // Same picture, different metadata: once stripped, both files are byte for byte the same.
    expect(bytes).toEqual(accepted(BASE_JPEG).bytes);
  });

  it('a comment holding a script is dropped, not stored', () => {
    const { bytes } = accepted(withComment(BASE_JPEG, '<script>alert(1)</script>'));
    expect(ascii(bytes)).not.toContain('<script>');
  });
});

describe('refused files', () => {
  it.each(BAD_FILES)('%s', (_label, file, problem) => {
    expect(checkJpeg(file, PHOTO)).toEqual({ ok: false, problem });
  });

  it('a file over 2 MB, before it is read any further', () => {
    const big = withComment(BASE_JPEG, 'x'.repeat(60_000));
    let file = big;
    while (file.length <= PHOTO_MAX_BYTES) file = withComment(file, 'x'.repeat(60_000));
    expect(checkJpeg(file, PHOTO)).toEqual({ ok: false, problem: 'too-large' });
    // Just under the limit, the same comments are fine (and stripped).
    expect(accepted(big).bytes.length).toBeLessThan(BASE_JPEG.length);
  });

  it('a thumbnail larger than 320 px, but a 320 px one is fine', () => {
    const limits = { maxBytes: PHOTO_MAX_BYTES, maxSide: THUMB_MAX_SIDE };
    expect(checkJpeg(withSize(BASE_JPEG, 321, 200), limits)).toEqual({
      ok: false,
      problem: 'too-many-pixels',
    });
    expect(accepted(withSize(BASE_JPEG, 320, 240), limits)).toMatchObject({ width: 320 });
  });
});
