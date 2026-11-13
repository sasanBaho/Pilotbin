/**
 * The QR reader for the in-app scanner (D-179 §9). The browser's own `BarcodeDetector` where it
 * reads QR codes (Chrome on Android, macOS); elsewhere (iPhone Safari, Firefox, Chrome on Linux)
 * the `barcode-detector` ponyfill: ZXing-C++ compiled to WebAssembly, the same API. Its `.wasm`
 * file is served by us (copied into the build by scripts/copy-scanner-wasm.ts), never fetched from
 * a CDN, and the ponyfill is loaded only when the scanner needs it.
 */
export interface QrDetector {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue: string }>>;
}

interface NativeDetectorClass {
  new (options: { formats: string[] }): QrDetector;
  getSupportedFormats(): Promise<readonly string[]>;
}

/** Where the build puts the reader's WebAssembly file, named by its version (cache-safe). */
export function scannerWasmPath(version: string): string {
  return `/vendor/zxing_reader-${version}.wasm`;
}

/** The browser's own detector, when it has one that reads QR codes. */
export async function nativeDetector(scope: object = globalThis): Promise<QrDetector | null> {
  const Native = (scope as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (Native === undefined) return null;
  try {
    const formats = await Native.getSupportedFormats();
    return formats.includes('qr_code') ? new Native({ formats: ['qr_code'] }) : null;
  } catch {
    return null;
  }
}

/** The ponyfill, from our own copy of the WebAssembly file. */
export async function ponyfillDetector(): Promise<QrDetector> {
  const { BarcodeDetector, prepareZXingModule, ZXING_WASM_VERSION } =
    await import('barcode-detector/ponyfill');
  prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) =>
        path.endsWith('.wasm') ? scannerWasmPath(ZXING_WASM_VERSION) : `${prefix}${path}`,
    },
  });
  return new BarcodeDetector({ formats: ['qr_code'] });
}

export async function createQrDetector(
  load: { native: () => Promise<QrDetector | null>; ponyfill: () => Promise<QrDetector> } = {
    native: () => nativeDetector(),
    ponyfill: ponyfillDetector,
  },
): Promise<QrDetector> {
  return (await load.native()) ?? (await load.ponyfill());
}
