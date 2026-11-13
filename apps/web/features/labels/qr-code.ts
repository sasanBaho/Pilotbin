import { correction, generate } from 'lean-qr';

/**
 * A QR code's modules (D-179), shared by the PDF labels and the item page's on-screen code: level M,
 * as runs of dark modules, row by row (one rectangle each). Kept apart from the PDF writer so the
 * item page loads only this.
 */
export function qrRuns(url: string): {
  size: number;
  runs: Array<[x: number, y: number, w: number]>;
} {
  const code = generate(url, { minCorrectionLevel: correction.M });
  const runs: Array<[number, number, number]> = [];
  for (let y = 0; y < code.size; y += 1) {
    let x = 0;
    while (x < code.size) {
      if (!code.get(x, y)) {
        x += 1;
        continue;
      }
      const start = x;
      while (x < code.size && code.get(x, y)) x += 1;
      runs.push([start, y, x - start]);
    }
  }
  return { size: code.size, runs };
}
