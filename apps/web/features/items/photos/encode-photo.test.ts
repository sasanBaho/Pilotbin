import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ createCanvas: vi.fn() }));
vi.mock('./canvas', () => ({ createCanvas: state.createCanvas }));

import {
  encodePhoto,
  MAX_SOURCE_BYTES,
  orientationMode,
  PhotoProblem,
  resetOrientationMode,
  type OrientationMode,
} from './encode-photo';
import { uprightTransform } from './orientation';

/**
 * The browser codec (D-094) with a fake canvas, image decoder and createImageBitmap, since jsdom
 * has none. The real thing runs in Chrome in E2E journey 5. Here: which orientation path a
 * browser gets, that each path ends with an upright picture of the right size, and the refusals.
 */
interface Drawn {
  width: number;
  height: number;
  transform: number[] | null;
  drawn: Array<{ w: number; h: number }>;
}
const canvases: Drawn[] = [];
/** How the fake browser decodes: whether bitmaps and <img> apply the Exif tag, and failures. */
const browser = {
  bitmapUpright: true,
  imgUpright: true,
  bitmapFails: false,
  imgFails: false,
  /** Size of the next decoded picture as stored (the probe is 16 × 8). */
  next: { width: 64, height: 32 },
  /** The Exif tag of the next photo (the probe is always 6). */
  orientation: 6,
  blobSize: 100_000,
  toBlobNull: false,
};
const PROBE = { width: 16, height: 8 };
/** True while the codec decodes its probe; afterwards decodes are the user's photo. */
let probing = true;

/** A decoded picture: as stored, or turned (5–8 swap sides) when the decoder applies the tag. */
function decoded(applies: boolean, size: { width: number; height: number }, orientation: number) {
  const swap = applies && orientation >= 5;
  return {
    width: swap ? size.height : size.width,
    height: swap ? size.width : size.height,
    upright: applies,
    close: vi.fn(),
  };
}

beforeEach(() => {
  canvases.length = 0;
  Object.assign(browser, {
    bitmapUpright: true,
    imgUpright: true,
    bitmapFails: false,
    imgFails: false,
    next: { width: 64, height: 32 },
    orientation: 6,
    blobSize: 100_000,
    toBlobNull: false,
  });
  resetOrientationMode();
  probing = true;
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn((_blob: Blob, options?: { imageOrientation?: string }) => {
      if (browser.bitmapFails) return Promise.reject(new Error('cannot decode'));
      const applies = options?.imageOrientation === 'from-image' && browser.bitmapUpright;
      const size = probing ? PROBE : browser.next;
      return Promise.resolve(decoded(applies, size, probing ? 6 : browser.orientation));
    }),
  );
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 0;
      naturalHeight = 0;
      upright = false;
      decoding = '';
      src = '';
      decode() {
        if (browser.imgFails) return Promise.reject(new Error('cannot decode'));
        const d = decoded(
          browser.imgUpright,
          probing ? PROBE : browser.next,
          probing ? 6 : browser.orientation,
        );
        this.naturalWidth = d.width;
        this.naturalHeight = d.height;
        this.upright = d.upright;
        return Promise.resolve();
      }
    },
  );
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  state.createCanvas.mockImplementation((width: number, height: number) => {
    const record: Drawn = { width, height, transform: null, drawn: [] };
    canvases.push(record);
    let lastSource: { upright?: boolean } | null = null;
    const canvas = {
      get width() {
        return record.width;
      },
      set width(v: number) {
        record.width = v;
      },
      get height() {
        return record.height;
      },
      set height(v: number) {
        record.height = v;
      },
      getContext: () => ({
        imageSmoothingQuality: 'low',
        setTransform: (...m: number[]) => {
          record.transform = m;
        },
        drawImage: (
          source: { upright?: boolean },
          _x: number,
          _y: number,
          w?: number,
          h?: number,
        ) => {
          lastSource = source;
          record.drawn.push({ w: w ?? 0, h: h ?? 0 });
        },
        // The probe canvas: red on top only if what was drawn was upright.
        getImageData: (_x: number, y: number) => ({
          data:
            lastSource?.upright === true
              ? y < 8
                ? [230, 20, 20, 255]
                : [20, 20, 230, 255]
              : [120, 20, 120, 255],
        }),
      }),
      toBlob: (done: (b: Blob | null) => void) => {
        done(browser.toBlobNull ? null : new Blob([new Uint8Array(browser.blobSize)]));
      },
    };
    return canvas;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A JPEG whose Exif says orientation 6, as a phone camera writes a portrait photo. */
function portraitFile(): File {
  const tiff = [
    0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
  ];
  const body = [...new TextEncoder().encode('Exif\u0000\u0000'), ...tiff];
  const bytes = new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe1,
    0,
    body.length + 2,
    ...body,
    0xff,
    0xda,
    0,
    2,
  ]);
  return new File([bytes], 'portrait.jpg', { type: 'image/jpeg' });
}

/** Sets up the fake browser, lets the codec learn its orientation path, and returns it. */
async function modeFor(setup: Partial<typeof browser>): Promise<OrientationMode> {
  Object.assign(browser, setup);
  const mode = await orientationMode();
  probing = false;
  return mode;
}

describe('which orientation path a browser gets', () => {
  it('bitmap: createImageBitmap applies the tag', async () => {
    expect(await modeFor({})).toBe('bitmap');
  });

  it('img: bitmaps ignore the tag (older Safari), an <img> applies it', async () => {
    expect(await modeFor({ bitmapUpright: false })).toBe('img');
  });

  it('manual: neither applies it', async () => {
    expect(await modeFor({ bitmapUpright: false, imgUpright: false })).toBe('manual');
  });

  it('decided once per page', async () => {
    await modeFor({});
    browser.bitmapUpright = false;
    expect(await orientationMode()).toBe('bitmap');
  });
});

describe('every path ends upright: a 64 × 32 sensor picture tagged 6 becomes 32 × 64', () => {
  it.each([
    ['bitmap', {}],
    ['img', { bitmapUpright: false }],
    ['manual', { bitmapUpright: false, imgUpright: false }],
  ] as const)('%s', async (mode, setup) => {
    expect(await modeFor(setup)).toBe(mode);
    canvases.length = 0;
    const result = await encodePhoto(portraitFile());
    expect(result).toMatchObject({ width: 32, height: 64 });
    const [photo, thumb] = canvases;
    expect(photo).toMatchObject({ width: 32, height: 64 });
    expect(thumb).toMatchObject({ width: 32, height: 64 });
    if (mode === 'manual') {
      // Turned by hand: the stored 64 × 32 picture is drawn through the orientation-6 transform.
      expect(photo?.transform).toEqual(uprightTransform(6, 64, 32));
      expect(photo?.drawn).toEqual([{ w: 64, h: 32 }]);
    } else {
      // Already upright from the decoder: no turning.
      expect(photo?.transform).toEqual([1, 0, 0, 1, 0, 0]);
      expect(photo?.drawn).toEqual([{ w: 32, h: 64 }]);
    }
  });
});

describe('sizes and limits', () => {
  it('a large picture is scaled to 1600 px on its long side, the thumbnail to 320', async () => {
    await modeFor({ next: { width: 4000, height: 3000 }, orientation: 1 });
    canvases.length = 0;
    const result = await encodePhoto(new File(['x'], 'big.jpg', { type: 'image/jpeg' }));
    expect(result).toMatchObject({ width: 1600, height: 1200 });
    expect(canvases.map((c) => [c.width, c.height])).toEqual([
      [1600, 1200],
      [320, 240],
    ]);
  });

  it('HEIC this browser can’t open: "heic"; another unreadable picture: "unsupported"', async () => {
    await modeFor({ bitmapFails: true, imgFails: true });
    const heic = new File(['x'], 'IMG_0001.HEIC', { type: '' });
    await expect(encodePhoto(heic)).rejects.toEqual(new PhotoProblem('heic'));
    await expect(encodePhoto(new File(['x'], 'a.png', { type: 'image/png' }))).rejects.toEqual(
      new PhotoProblem('unsupported'),
    );
  });

  it('HEIC that decodes (Safari) is fine', async () => {
    await modeFor({ orientation: 1 });
    const heic = new File(['x'], 'IMG_0001.heic', { type: 'image/heic' });
    await expect(encodePhoto(heic)).resolves.toMatchObject({ width: 64, height: 32 });
  });

  it('not a picture at all: "unsupported", without decoding', async () => {
    await modeFor({});
    const decode = vi.mocked(createImageBitmap);
    decode.mockClear();
    await expect(
      encodePhoto(new File(['%PDF'], 'a.pdf', { type: 'application/pdf' })),
    ).rejects.toEqual(new PhotoProblem('unsupported'));
    expect(decode).not.toHaveBeenCalled();
  });

  it('too large to process: an original over 50 MB, over 60 million pixels, or a canvas that fails', async () => {
    await modeFor({});
    const huge = new File(['x'], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(huge, 'size', { value: MAX_SOURCE_BYTES + 1 });
    await expect(encodePhoto(huge)).rejects.toEqual(new PhotoProblem('too-large'));
    browser.next = { width: 10_000, height: 7_000 };
    await expect(encodePhoto(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))).rejects.toEqual(
      new PhotoProblem('too-large'),
    );
    browser.next = { width: 64, height: 32 };
    browser.toBlobNull = true;
    await expect(encodePhoto(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))).rejects.toEqual(
      new PhotoProblem('too-large'),
    );
  });

  it('a JPEG still over 2 MB at the lowest quality is too large', async () => {
    await modeFor({ blobSize: 2 * 1024 * 1024 + 1 });
    await expect(encodePhoto(new File(['x'], 'a.jpg', { type: 'image/jpeg' }))).rejects.toEqual(
      new PhotoProblem('too-large'),
    );
  });
});
