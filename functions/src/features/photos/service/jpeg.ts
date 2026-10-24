/**
 * The server's check of an uploaded photo (D-094, SECURITY §6.3): no decoding and no image
 * library. The browser has already re-encoded the picture; this walks the JPEG's segments,
 * refuses anything that is not a plain baseline or progressive JPEG within the limits, and
 * returns a copy without metadata.
 *
 * - **Kept:** what decoding needs: APP0 (JFIF), APP14 (Adobe colour transform), DQT, DHT, DRI,
 *   the frame header and the scans.
 * - **Dropped:** APP1–APP13 and APP15 (Exif with GPS, XMP, ICC, Photoshop…), comments, and the
 *   JPGn extension segments.
 * - **Refused:**
 *   - anything before the start marker or after the end marker (a file that is also an archive
 *     or a page);
 *   - a truncated or malformed segment;
 *   - no frame, or more than one;
 *   - lossless, arithmetic-coded or hierarchical JPEGs;
 *   - more than the size or side limits.
 */
export type JpegProblem =
  | 'empty'
  | 'too-large'
  | 'not-jpeg'
  | 'truncated'
  | 'bad-segment'
  | 'no-frame'
  | 'unsupported-frame'
  | 'too-many-pixels'
  | 'trailing-data';

export type JpegCheck =
  | { ok: true; width: number; height: number; bytes: Uint8Array }
  | { ok: false; problem: JpegProblem };

export interface JpegLimits {
  maxBytes: number;
  /** The longer side, in pixels. */
  maxSide: number;
}

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
/** Baseline, extended sequential and progressive Huffman frames. */
const SUPPORTED_FRAMES = new Set([0xc0, 0xc1, 0xc2]);
/** Lossless, arithmetic-coded and differential frames. */
const UNSUPPORTED_FRAMES = new Set([0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
/** Segments decoding needs. */
const KEPT = new Set([0xe0, 0xee, 0xdb, 0xc4, 0xdd]);
/** Segments with no part in decoding: metadata, comments and extensions. */
const isDropped = (marker: number) =>
  (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) ||
  marker === 0xfe ||
  (marker >= 0xf0 && marker <= 0xfd);

const u16 = (bytes: Uint8Array, at: number) => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);

/** Where a scan's entropy-coded data ends: the next marker that isn't a stuffed byte or RSTn. */
function scanEnd(bytes: Uint8Array, from: number): number {
  let i = from;
  while (i < bytes.length - 1) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const next = bytes[i + 1] ?? 0;
    if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) i += 2;
    else if (next === 0xff) i += 1;
    else return i;
  }
  return -1;
}

export function checkJpeg(input: Uint8Array, limits: JpegLimits): JpegCheck {
  const fail = (problem: JpegProblem): JpegCheck => ({ ok: false, problem });
  if (input.length === 0) return fail('empty');
  if (input.length > limits.maxBytes) return fail('too-large');
  if (input.length < 4 || input[0] !== 0xff || input[1] !== SOI) return fail('not-jpeg');

  const kept: Uint8Array[] = [input.subarray(0, 2)];
  let frame: { width: number; height: number } | null = null;
  let scans = 0;
  let pos = 2;
  for (;;) {
    if (pos >= input.length - 1) return fail('truncated');
    if (input[pos] !== 0xff) return fail('bad-segment');
    // Fill bytes (0xFF repeated) may precede a marker.
    let at = pos + 1;
    while (input[at] === 0xff && at < input.length - 1) at += 1;
    const marker = input[at] ?? 0;
    const start = at - 1;

    if (marker === EOI) {
      if (frame === null || scans === 0) return fail('no-frame');
      if (at + 1 !== input.length) return fail('trailing-data');
      kept.push(input.subarray(start, at + 1));
      break;
    }
    if (
      marker === SOI ||
      marker === 0x00 ||
      marker === 0x01 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      return fail('bad-segment');
    }
    if (at + 2 >= input.length) return fail('truncated');
    const length = u16(input, at + 1);
    const end = at + 1 + length;
    if (length < 2) return fail('bad-segment');
    if (end > input.length) return fail('truncated');

    if (SUPPORTED_FRAMES.has(marker)) {
      if (frame !== null) return fail('bad-segment');
      const precision = input[at + 3];
      const height = u16(input, at + 4);
      const width = u16(input, at + 6);
      const components = input[at + 8] ?? 0;
      if (precision !== 8 || (components !== 1 && components !== 3)) {
        return fail('unsupported-frame');
      }
      if (length !== 8 + 3 * components || width === 0 || height === 0) {
        return fail('bad-segment');
      }
      if (Math.max(width, height) > limits.maxSide) return fail('too-many-pixels');
      frame = { width, height };
      kept.push(input.subarray(start, end));
      pos = end;
    } else if (UNSUPPORTED_FRAMES.has(marker) || marker === 0xcc || marker === 0xdc) {
      // DAC (arithmetic coding) and DNL (height given after the scan) too.
      return fail('unsupported-frame');
    } else if (marker === SOS) {
      if (frame === null) return fail('no-frame');
      const dataEnd = scanEnd(input, end);
      if (dataEnd < 0) return fail('truncated');
      scans += 1;
      kept.push(input.subarray(start, dataEnd));
      pos = dataEnd;
    } else if (KEPT.has(marker)) {
      kept.push(input.subarray(start, end));
      pos = end;
    } else if (isDropped(marker)) {
      pos = end;
    } else {
      // Anything else (JPG, DHP, EXP, reserved): not something a browser writes.
      return fail('bad-segment');
    }
  }

  // The loop ends only at EOI, after checking there is a frame and a scan.
  const total = kept.reduce((sum, part) => sum + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of kept) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return { ok: true, width: frame.width, height: frame.height, bytes };
}
