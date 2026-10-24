import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Photo test files (D-094). Two real JPEGs, 64 × 48:
 * - base.jpg: written by macOS `sips`, with its own Exif (APP1) and Photoshop (APP13) segments;
 * - gps.jpg: the same picture with an Exif segment holding GPS coordinates (43.653 N, 79.382 W),
 *   which Apple's ImageIO reads back as a location.
 *
 * The bad files are built from them: each changes one thing a hostile or broken upload would.
 */
const dir = import.meta.dirname;
export const BASE_JPEG = new Uint8Array(readFileSync(join(dir, 'base.jpg')));
export const GPS_JPEG = new Uint8Array(readFileSync(join(dir, 'gps.jpg')));

const bytes = (...parts: Array<Uint8Array | number[] | string>) => {
  const arrays = parts.map((p) =>
    typeof p === 'string'
      ? new TextEncoder().encode(p)
      : p instanceof Uint8Array
        ? p
        : new Uint8Array(p),
  );
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
};

/** The offset of the first segment with this marker (after SOI). */
export function segmentAt(jpeg: Uint8Array, marker: number): number {
  let pos = 2;
  while (pos < jpeg.length - 3) {
    if (jpeg[pos + 1] === marker) return pos;
    pos += 2 + (((jpeg[pos + 2] ?? 0) << 8) | (jpeg[pos + 3] ?? 0));
  }
  return -1;
}

/** A copy with the frame header's height and width set. */
export function withSize(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  const out = jpeg.slice();
  const sof = segmentAt(out, 0xc0);
  out[sof + 5] = height >> 8;
  out[sof + 6] = height & 0xff;
  out[sof + 7] = width >> 8;
  out[sof + 8] = width & 0xff;
  return out;
}

/** A comment segment (COM) with this text, inserted after SOI. */
export function withComment(jpeg: Uint8Array, text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  return bytes(
    jpeg.subarray(0, 2),
    [0xff, 0xfe, (body.length + 2) >> 8, (body.length + 2) & 0xff],
    body,
    jpeg.subarray(2),
  );
}

/** A copy whose frame marker is `marker` (e.g. 0xC3, lossless). */
export function withFrameMarker(jpeg: Uint8Array, marker: number): Uint8Array {
  const out = jpeg.slice();
  out[segmentAt(out, 0xc0) + 1] = marker;
  return out;
}

const ZIP_LOCAL_HEADER = [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00];

/** Hostile or broken uploads, and the problem each must be refused with. */
export const BAD_FILES: Array<[label: string, file: Uint8Array, problem: string]> = [
  // Wrong type: the content type said JPEG, the bytes are something else.
  [
    'a PNG',
    bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], new Uint8Array(64)),
    'not-jpeg',
  ],
  ['a GIF', bytes('GIF89a', new Uint8Array(32)), 'not-jpeg'],
  ['a WebP', bytes('RIFF', [0x20, 0, 0, 0], 'WEBPVP8 ', new Uint8Array(32)), 'not-jpeg'],
  ['a HEIC', bytes([0, 0, 0, 0x18], 'ftypheic', new Uint8Array(32)), 'not-jpeg'],
  ['a PDF', bytes('%PDF-1.7\n', new Uint8Array(32)), 'not-jpeg'],
  ['an HTML page', bytes('<html><script>alert(1)</script></html>'), 'not-jpeg'],
  ['an empty file', new Uint8Array(0), 'empty'],
  // Polyglots: a valid JPEG that is also something else.
  [
    'a JPEG with a ZIP archive after its end',
    bytes(BASE_JPEG, ZIP_LOCAL_HEADER, new Uint8Array(40)),
    'trailing-data',
  ],
  [
    'a JPEG with a page after its end',
    bytes(BASE_JPEG, '<script>alert(1)</script>'),
    'trailing-data',
  ],
  ['a page in front of a JPEG', bytes('<!--', BASE_JPEG), 'not-jpeg'],
  // Corrupt.
  [
    'a JPEG cut off in its scan',
    BASE_JPEG.subarray(0, Math.floor(BASE_JPEG.length * 0.9)),
    'truncated',
  ],
  ['a JPEG without its end marker', BASE_JPEG.subarray(0, BASE_JPEG.length - 2), 'truncated'],
  ['a JPEG cut off in its headers', BASE_JPEG.subarray(0, 40), 'truncated'],
  ['a frame with width 0', withSize(BASE_JPEG, 0, 48), 'bad-segment'],
  [
    'a second start marker',
    bytes(BASE_JPEG.subarray(0, 2), [0xff, 0xd8], BASE_JPEG.subarray(2)),
    'bad-segment',
  ],
  ['a lossless JPEG', withFrameMarker(BASE_JPEG, 0xc3), 'unsupported-frame'],
  ['an arithmetic-coded JPEG', withFrameMarker(BASE_JPEG, 0xc9), 'unsupported-frame'],
  // Oversized.
  ['a photo wider than 1600 px', withSize(BASE_JPEG, 1601, 48), 'too-many-pixels'],
  [
    'a decompression bomb (65,000 × 65,000)',
    withSize(BASE_JPEG, 65_000, 65_000),
    'too-many-pixels',
  ],
];
