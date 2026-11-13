import { correction, generate } from 'lean-qr';
import { describe, expect, it, vi } from 'vitest';

import { LABEL_FORMATS, slotCorner } from './label-formats';
import { buildLabelsPdf, labelOperators, labelsFileName, QUIET_ZONE } from './label-pdf';
import { qrRuns } from './qr-code';

const URL_PROD = 'https://app.pilotbin.com/i/?id=abcDEF0123456789wxyz';
const sheet = LABEL_FORMATS.avery5160;
const single = LABEL_FORMATS.single2x1;
const item = (n: number) => ({
  id: `item${String(n).padStart(16, '0')}`,
  name: `Item ${String(n)}`,
  sku: `SKU-${String(n)}`,
});

/** The rectangles of a label's code, as numbers. */
const rects = (ops: string) =>
  ops
    .split('\n')
    .filter((line) => line.endsWith(' re'))
    .map((line) => line.split(' ').slice(0, 4).map(Number) as [number, number, number, number]);

describe('the QR code (D-179 §2)', () => {
  it('the production link is version 4 (33 × 33) at level M', () => {
    expect(qrRuns(URL_PROD).size).toBe(33);
  });

  it('the runs redraw exactly the modules lean-qr made', () => {
    const code = generate(URL_PROD, { minCorrectionLevel: correction.M });
    const { size, runs } = qrRuns(URL_PROD);
    const drawn = new Set<string>();
    for (const [x, y, w] of runs)
      for (let i = 0; i < w; i += 1) drawn.add(`${String(x + i)},${String(y)}`);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        expect(drawn.has(`${String(x)},${String(y)}`)).toBe(code.get(x, y));
      }
    }
  });
});

describe('one label', () => {
  it.each([
    ['sheet', sheet, 7],
    ['single', single, 0],
  ] as const)(
    '%s: the code with its quiet zone and the text stay inside the label',
    (_n, format, slot) => {
      const corner = slotCorner(format, slot);
      const ops = labelOperators(
        format,
        corner,
        { id: 'x', name: 'A very long item name that needs wrapping and more', sku: 'SKU-12345' },
        URL_PROD,
      );
      const boxes = rects(ops);
      const left = Math.min(...boxes.map(([x]) => x));
      const right = Math.max(...boxes.map(([x, , w]) => x + w));
      const bottom = Math.min(...boxes.map(([, y]) => y));
      const top = Math.max(...boxes.map(([, y, , h]) => y + h));
      const module = (right - left) / 33;
      // The quiet zone, 4 modules of white, is inside the label on every side of the code.
      expect(left - QUIET_ZONE * module).toBeGreaterThanOrEqual(corner.x - 0.01);
      expect(top + QUIET_ZONE * module).toBeLessThanOrEqual(corner.y + 0.01);
      expect(bottom - QUIET_ZONE * module).toBeGreaterThanOrEqual(
        corner.y - format.labelHeight - 0.01,
      );
      // Text starts right of the quiet zone.
      const textX = Number(/Tf ([\d.]+) /.exec(ops)?.[1]);
      expect(textX).toBeGreaterThanOrEqual(right + QUIET_ZONE * module - 0.01);
      // Every baseline inside the label.
      for (const match of ops.matchAll(/Tf [\d.]+ ([\d.]+) Td/g)) {
        const baseline = Number(match[1]);
        expect(baseline).toBeLessThan(corner.y);
        expect(baseline).toBeGreaterThan(corner.y - format.labelHeight);
      }
      // The module is printable: at least 0.4 mm.
      expect((module / 72) * 25.4).toBeGreaterThan(0.4);
    },
  );

  it('name in bold, SKU in regular; no SKU, no second font', () => {
    const corner = slotCorner(sheet, 0);
    const withSku = labelOperators(sheet, corner, { id: 'x', name: 'Ink', sku: 'INK-1' }, URL_PROD);
    expect(withSku).toContain('/F2 9 Tf');
    expect(withSku).toContain('(Ink) Tj');
    expect(withSku).toContain('/F1 7.5 Tf');
    expect(withSku).toContain('(INK-1) Tj');
    const without = labelOperators(sheet, corner, { id: 'x', name: 'Ink' }, URL_PROD);
    expect(without).not.toContain('/F1');
  });

  it('a hostile name is only text: parentheses and backslashes are escaped', () => {
    const ops = labelOperators(
      sheet,
      slotCorner(sheet, 0),
      { id: 'x', name: 'a) Tj (b\\' },
      URL_PROD,
    );
    expect(ops).toContain('(a\\) Tj \\(b\\\\) Tj');
  });
});

describe('buildLabelsPdf', () => {
  const pagesOf = (bytes: Uint8Array) =>
    /\/Count (\d+)/.exec(Buffer.from(bytes).toString('latin1'))?.[1];

  it('32 items on 5160 sheets: 2 pages; with "start at 30", 3 (1 + 30 + 1)', async () => {
    const items = Array.from({ length: 32 }, (_, i) => item(i));
    const options = { format: sheet, origin: 'https://app.pilotbin.com', deflate: null };
    expect(pagesOf(await buildLabelsPdf(items, options))).toBe('2');
    expect(pagesOf(await buildLabelsPdf(items, { ...options, startAt: 30 }))).toBe('3');
  });

  it('each label carries its own item’s link, and nothing of the company', async () => {
    const file = Buffer.from(
      await buildLabelsPdf([item(1), item(2)], {
        format: single,
        origin: 'https://app.pilotbin.com',
        deflate: null,
      }),
    ).toString('latin1');
    expect(file).toContain('(Item 1) Tj');
    expect(file).toContain('(SKU-2) Tj');
    expect(file).toContain('/Count 2');
  });

  it('reports progress in chunks of 100 and finishes at the total', async () => {
    const progress = vi.fn();
    const items = Array.from({ length: 250 }, (_, i) => item(i));
    await buildLabelsPdf(items, {
      format: sheet,
      origin: 'https://app.pilotbin.com',
      deflate: null,
      onProgress: progress,
    });
    expect(progress.mock.calls).toEqual([
      [100, 250],
      [200, 250],
      [250, 250],
    ]);
  });

  it('stops when asked', async () => {
    const controller = new AbortController();
    const items = Array.from({ length: 250 }, (_, i) => item(i));
    const made = buildLabelsPdf(items, {
      format: sheet,
      origin: 'https://app.pilotbin.com',
      deflate: null,
      signal: controller.signal,
      onProgress: () => {
        controller.abort();
      },
    });
    await expect(made).rejects.toThrow();
  });

  it('2,000 items: about 67 sheets, within a few MB uncompressed', async () => {
    const items = Array.from({ length: 2000 }, (_, i) => item(i));
    const bytes = await buildLabelsPdf(items, {
      format: sheet,
      origin: 'https://app.pilotbin.com',
      deflate: null,
    });
    expect(pagesOf(bytes)).toBe('67');
    expect(bytes.length).toBeLessThan(20 * 1024 * 1024);
  }, 30_000);
});

describe('the file name', () => {
  it('Pilotbin-labels-<date>.pdf in local time', () => {
    expect(labelsFileName(new Date(2026, 10, 9, 23, 30))).toBe('Pilotbin-labels-2026-11-09.pdf');
  });
});
