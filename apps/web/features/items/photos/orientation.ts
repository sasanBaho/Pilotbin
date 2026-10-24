/**
 * Photo orientation and sizing (D-094), pure so they can be tested without a browser.
 *
 * A camera stores a photo as the sensor saw it and writes how to turn it upright in the Exif
 * Orientation tag (1–8). Most browsers apply it when decoding; some Safari versions don't for
 * createImageBitmap. When neither decoding path gives an upright picture, encode-photo reads the
 * tag here and turns the canvas itself.
 */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const u16 = (b: Uint8Array, at: number, little: boolean) =>
  little ? (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) : ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u32 = (b: Uint8Array, at: number, little: boolean) =>
  little
    ? (u16(b, at, true) | (u16(b, at + 2, true) << 16)) >>> 0
    : ((u16(b, at, false) << 16) | u16(b, at + 2, false)) >>> 0;

/** The Exif Orientation of a JPEG, or 1 (upright) if there is none or the file isn't a JPEG. */
export function readJpegOrientation(bytes: Uint8Array): Orientation {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let pos = 2;
  while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
    const marker = bytes[pos + 1] ?? 0;
    if (marker === 0xda || marker === 0xd9) return 1; // the scan starts: no Exif before it
    const length = u16(bytes, pos + 2, false);
    const start = pos + 4;
    if (
      marker === 0xe1 &&
      length >= 16 &&
      String.fromCharCode(...bytes.subarray(start, start + 6)) === 'Exif\u0000\u0000'
    ) {
      const tiff = start + 6;
      const little = bytes[tiff] === 0x49; // "II" little-endian, "MM" big-endian
      const ifd = tiff + u32(bytes, tiff + 4, little);
      const count = u16(bytes, ifd, little);
      for (let i = 0; i < count; i += 1) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > bytes.length) break;
        if (u16(bytes, entry, little) === 0x0112) {
          const value = u16(bytes, entry + 8, little);
          return value >= 1 && value <= 8 ? (value as Orientation) : 1;
        }
      }
      return 1;
    }
    pos += 2 + length;
  }
  return 1;
}

/** Orientations 5–8 swap width and height. */
export const swapsSides = (o: Orientation) => o >= 5;

/**
 * The canvas transform that draws a picture of `width` × `height` (as stored) upright, for
 * `ctx.setTransform(a, b, c, d, e, f)` followed by `drawImage(source, 0, 0, width, height)`.
 * The canvas must be `height` × `width` when swapsSides(o).
 */
export function uprightTransform(
  o: Orientation,
  width: number,
  height: number,
): [number, number, number, number, number, number] {
  switch (o) {
    case 2:
      return [-1, 0, 0, 1, width, 0];
    case 3:
      return [-1, 0, 0, -1, width, height];
    case 4:
      return [1, 0, 0, -1, 0, height];
    case 5:
      return [0, 1, 1, 0, 0, 0];
    case 6:
      return [0, 1, -1, 0, height, 0];
    case 7:
      return [0, -1, -1, 0, height, width];
    case 8:
      return [0, -1, 1, 0, 0, width];
    default:
      return [1, 0, 0, 1, 0, 0];
  }
}

/** The largest size within `max` on the long side, keeping the shape; never enlarged. */
export function fitWithin(
  width: number,
  height: number,
  max: number,
): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
