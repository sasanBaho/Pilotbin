import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE, THUMB_MAX_SIDE } from '@pilotbin/shared';

import { createCanvas } from './canvas';
import { ORIENTATION_PROBE_BASE64 } from './orientation-probe';
import {
  fitWithin,
  readJpegOrientation,
  swapsSides,
  uprightTransform,
  type Orientation,
} from './orientation';

/**
 * The browser's half of a photo (D-094): any picture this browser can decode becomes two JPEGs,
 * the photo at most 1600 px on its long side and a 320 px thumbnail, each at most 2 MB. Drawing
 * on a canvas drops every piece of metadata; the server strips again anyway.
 */
export interface EncodedPhoto {
  photo: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

export type PhotoProblemKind = 'unsupported' | 'heic' | 'too-large';

export class PhotoProblem extends Error {
  override readonly name = 'PhotoProblem';
  constructor(readonly kind: PhotoProblemKind) {
    super(kind);
  }
}

/** Bigger originals than this aren't even read (a phone photo is 3–15 MB). */
export const MAX_SOURCE_BYTES = 50 * 1024 * 1024;
/** Decoded pixels beyond this would need too much memory on a phone. */
export const MAX_SOURCE_PIXELS = 60_000_000;
const QUALITIES = [0.85, 0.72, 0.6] as const;

const isHeic = (file: File) => /^image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

type Drawable = ImageBitmap | HTMLImageElement;
interface Decoded {
  source: Drawable;
  /** As stored; the picture is upright once `orientation` is applied. */
  width: number;
  height: number;
  orientation: Orientation;
  close: () => void;
}

/**
 * How this browser gets an upright picture, learned once from a tiny photo tagged "turn 90°":
 * - `bitmap`: createImageBitmap with imageOrientation 'from-image' applies the tag;
 * - `img`: an <img> element applies it (and canvas draws it that way);
 * - `manual`: neither does, so the tag is read from the file and applied on the canvas.
 */
export type OrientationMode = 'bitmap' | 'img' | 'manual';
let detected: Promise<OrientationMode> | undefined;

const canvas = createCanvas;

function context2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (ctx === null) throw new PhotoProblem('too-large');
  return ctx;
}

async function loadImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // The decoded image stays usable after its URL is revoked.
    URL.revokeObjectURL(url);
  }
}

/** True when `source` (w × h) is the probe drawn upright: 8 × 16, red on top, blue below. */
function isUprightProbe(source: Drawable, width: number, height: number): boolean {
  if (width !== 8 || height !== 16) return false;
  const c = canvas(8, 16);
  const ctx = context2d(c);
  ctx.drawImage(source, 0, 0);
  const [r1 = 0, , b1 = 0] = ctx.getImageData(4, 3, 1, 1).data;
  const [r2 = 0, , b2 = 0] = ctx.getImageData(4, 12, 1, 1).data;
  return r1 > b1 + 60 && b2 > r2 + 60;
}

export function orientationMode(): Promise<OrientationMode> {
  detected ??= (async () => {
    const bytes = Uint8Array.from(atob(ORIENTATION_PROBE_BASE64), (c) => c.charCodeAt(0));
    const probe = new Blob([bytes], { type: 'image/jpeg' });
    try {
      const bitmap = await createImageBitmap(probe, { imageOrientation: 'from-image' });
      const upright = isUprightProbe(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
      if (upright) return 'bitmap';
    } catch {
      // createImageBitmap missing or refusing the option: try the next way.
    }
    try {
      const img = await loadImage(probe);
      if (isUprightProbe(img, img.naturalWidth, img.naturalHeight)) return 'img';
    } catch {
      // Fall through to doing it by hand.
    }
    return 'manual';
  })();
  return detected;
}

/** For tests of the fallback: forget what was learned. */
export function resetOrientationMode(): void {
  detected = undefined;
}

async function decodeUpright(file: File, mode: OrientationMode): Promise<Decoded> {
  const viaImg = async (): Promise<Decoded> => {
    const img = await loadImage(file);
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      orientation: 1,
      close: () => undefined,
    };
  };
  if (mode === 'img') return viaImg();
  if (mode === 'bitmap') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        orientation: 1,
        close: () => {
          bitmap.close();
        },
      };
    } catch {
      // Some formats (HEIC in Safari) decode only through <img>.
      return viaImg();
    }
  }
  // manual: decode as stored, then apply the file's own tag.
  const orientation = readJpegOrientation(
    new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()),
  );
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'none' });
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      orientation,
      close: () => {
        bitmap.close();
      },
    };
  } catch {
    const img = await viaImg();
    return { ...img, orientation };
  }
}

function toJpeg(c: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    c.toBlob(resolve, 'image/jpeg', quality);
  });
}

/** The smallest of the qualities that fits in 2 MB; too-large if none does. */
async function encodeWithin(c: HTMLCanvasElement): Promise<Blob> {
  for (const quality of QUALITIES) {
    const blob = await toJpeg(c, quality);
    if (blob === null) throw new PhotoProblem('too-large');
    if (blob.size <= PHOTO_MAX_BYTES) return blob;
  }
  throw new PhotoProblem('too-large');
}

/** Draws `decoded` upright into a new canvas whose long side is at most `max`. */
function drawUpright(decoded: Decoded, max: number): HTMLCanvasElement {
  const swap = swapsSides(decoded.orientation);
  const upright = swap
    ? { width: decoded.height, height: decoded.width }
    : { width: decoded.width, height: decoded.height };
  const size = fitWithin(upright.width, upright.height, max);
  const c = canvas(size.width, size.height);
  const ctx = context2d(c);
  ctx.imageSmoothingQuality = 'high';
  // The stored picture, scaled so that once turned it fills the canvas.
  const drawn = swap ? { width: size.height, height: size.width } : size;
  ctx.setTransform(...uprightTransform(decoded.orientation, drawn.width, drawn.height));
  ctx.drawImage(decoded.source, 0, 0, drawn.width, drawn.height);
  return c;
}

export async function encodePhoto(file: File): Promise<EncodedPhoto> {
  const heic = isHeic(file);
  if (!heic && !file.type.startsWith('image/')) throw new PhotoProblem('unsupported');
  if (file.size > MAX_SOURCE_BYTES) throw new PhotoProblem('too-large');
  let decoded: Decoded;
  try {
    decoded = await decodeUpright(file, await orientationMode());
  } catch {
    throw new PhotoProblem(heic ? 'heic' : 'unsupported');
  }
  try {
    if (decoded.width * decoded.height > MAX_SOURCE_PIXELS) throw new PhotoProblem('too-large');
    const photoCanvas = drawUpright(decoded, PHOTO_MAX_SIDE);
    const thumbSize = fitWithin(photoCanvas.width, photoCanvas.height, THUMB_MAX_SIDE);
    const thumbCanvas = canvas(thumbSize.width, thumbSize.height);
    const thumbCtx = context2d(thumbCanvas);
    thumbCtx.imageSmoothingQuality = 'high';
    thumbCtx.drawImage(photoCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
    const [photo, thumb] = await Promise.all([
      encodeWithin(photoCanvas),
      encodeWithin(thumbCanvas),
    ]);
    return { photo, thumb, width: photoCanvas.width, height: photoCanvas.height };
  } catch (error) {
    if (error instanceof PhotoProblem) throw error;
    // Out of memory or a canvas the browser couldn't make: too large for this device.
    throw new PhotoProblem('too-large');
  } finally {
    decoded.close();
  }
}
