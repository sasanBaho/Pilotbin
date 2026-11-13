// @vitest-environment node
import { readFileSync } from 'node:fs';

import { ZXING_WASM_VERSION } from 'barcode-detector/ponyfill';
import { describe, expect, it, vi } from 'vitest';

import { createQrDetector, nativeDetector, scannerWasmPath, type QrDetector } from './detector';

const fake: QrDetector = { detect: () => Promise.resolve([]) };
const noCodes = () => Promise.resolve([]);

function nativeClass(formats: readonly string[] | Error) {
  const made = vi.fn();
  class Native {
    constructor(options: { formats: string[] }) {
      made(options);
    }
    detect = noCodes;
    static getSupportedFormats() {
      return formats instanceof Error ? Promise.reject(formats) : Promise.resolve(formats);
    }
  }
  return { Native, made };
}

describe('the QR reader (D-179 §9)', () => {
  it('the browser’s own detector when it reads QR codes, asked for QR only', async () => {
    const { Native, made } = nativeClass(['ean_13', 'qr_code']);
    expect(await nativeDetector({ BarcodeDetector: Native })).not.toBeNull();
    expect(made).toHaveBeenCalledWith({ formats: ['qr_code'] });
  });

  it('none (iPhone Safari), one without QR, or one that fails: no native detector', async () => {
    expect(await nativeDetector({})).toBeNull();
    expect(await nativeDetector({ BarcodeDetector: nativeClass(['ean_13']).Native })).toBeNull();
    expect(
      await nativeDetector({ BarcodeDetector: nativeClass(new Error('x')).Native }),
    ).toBeNull();
  });

  it('falls back to the ponyfill only when there is no native one', async () => {
    const ponyfill = vi.fn(() => Promise.resolve(fake));
    await createQrDetector({ native: () => Promise.resolve(fake), ponyfill });
    expect(ponyfill).not.toHaveBeenCalled();
    expect(await createQrDetector({ native: () => Promise.resolve(null), ponyfill })).toBe(fake);
    expect(ponyfill).toHaveBeenCalledOnce();
  });

  it('the WebAssembly file is ours: the path the copy script writes, for the installed version', () => {
    const installed = JSON.parse(
      readFileSync(new URL('../../node_modules/zxing-wasm/package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(ZXING_WASM_VERSION).toBe(installed.version);
    expect(scannerWasmPath(ZXING_WASM_VERSION)).toBe(
      `/vendor/zxing_reader-${installed.version}.wasm`,
    );
    expect(scannerWasmPath(ZXING_WASM_VERSION)).not.toMatch(/^https?:/);
  });
});
