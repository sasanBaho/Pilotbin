import { correction, generate } from 'lean-qr';

import { itemLinkUrl } from '../scan/item-link';
import { pageSlots, slotCorner, type LabelFormat } from './label-formats';
import { fitLines } from './label-text';
import { pdfNumber, pdfString, writePdf, type Deflate, type PdfPage } from './pdf/pdf-writer';

/**
 * One PDF of QR labels (D-179 §5): each label is the item's link as a QR code (level M, with its
 * 4-module quiet zone), and beside it the item's name (bold, wrapped, "…" when longer) and SKU.
 * Nothing else: no company, no quantity, no price.
 */
export interface LabelItem {
  id: string;
  name: string;
  sku?: string | undefined;
}

/** Modules of white around the code, as the QR standard asks. */
export const QUIET_ZONE = 4;
/** The QR area's distance from the label's top, bottom and left edges. */
const EDGE = 2;
/** Labels made between pauses, so the page keeps responding and shows progress. */
export const LABELS_PER_CHUNK = 100;

/** The code's modules, row by row, as runs of dark modules: one rectangle each. */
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

/** The operators that draw one label with its top-left corner at (x, y). */
export function labelOperators(
  format: LabelFormat,
  corner: { x: number; y: number },
  item: LabelItem,
  url: string,
): string {
  const { size, runs } = qrRuns(url);
  const box = format.labelHeight - 2 * EDGE;
  const module = box / (size + 2 * QUIET_ZONE);
  const codeLeft = corner.x + EDGE + QUIET_ZONE * module;
  const codeTop = corner.y - EDGE - QUIET_ZONE * module;
  const ops: string[] = ['q', '0 g'];
  // One path for the whole code, filled once: no seams between neighbouring rectangles.
  for (const [x, y, w] of runs) {
    ops.push(
      `${pdfNumber(codeLeft + x * module)} ${pdfNumber(codeTop - (y + 1) * module)} ${pdfNumber(w * module)} ${pdfNumber(module)} re`,
    );
  }
  ops.push('f');

  const textLeft = corner.x + EDGE + box;
  const maxWidth = format.labelWidth - (textLeft - corner.x) - format.inset;
  const nameLines = fitLines(item.name, 'bold', format.nameSize, maxWidth, format.nameLines);
  const sku = item.sku?.trim() ?? '';
  const skuLines = sku === '' ? [] : fitLines(sku, 'regular', format.skuSize, maxWidth, 1);
  const nameLead = format.nameSize * 1.15;
  const skuLead = format.skuSize * 1.4;
  const blockHeight = nameLines.length * nameLead + skuLines.length * skuLead;
  // The text block centred on the label's height; baselines sit about 0.8 of a size down.
  let baseline = corner.y - (format.labelHeight - blockHeight) / 2 - format.nameSize * 0.85;
  for (const line of nameLines) {
    ops.push(
      `BT /F2 ${pdfNumber(format.nameSize)} Tf ${pdfNumber(textLeft)} ${pdfNumber(baseline)} Td ${pdfString(line)} Tj ET`,
    );
    baseline -= nameLead;
  }
  // The SKU's baseline one SKU line below the last name line's.
  baseline += nameLead - skuLead;
  for (const line of skuLines) {
    ops.push(
      `BT /F1 ${pdfNumber(format.skuSize)} Tf ${pdfNumber(textLeft)} ${pdfNumber(baseline)} Td ${pdfString(line)} Tj ET`,
    );
  }
  ops.push('Q');
  return ops.join('\n');
}

/** Gives the browser a turn (paint, input) between chunks of work. */
const pause = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * The PDF for these items in this format, starting at label `startAt` on the first sheet.
 * `onProgress(done, total)` after each chunk; `signal` stops it (rejects with the abort reason).
 */
export async function buildLabelsPdf(
  items: readonly LabelItem[],
  options: {
    format: LabelFormat;
    origin: string;
    startAt?: number;
    onProgress?: (done: number, total: number) => void;
    signal?: AbortSignal;
    deflate?: Deflate | null;
  },
): Promise<Uint8Array> {
  const { format, origin } = options;
  const slots = pageSlots(format, items.length, options.startAt ?? 1);
  const pages: PdfPage[] = [];
  let index = 0;
  for (const pageSlotsOfPage of slots) {
    const ops: string[] = [];
    for (const slot of pageSlotsOfPage) {
      const item = items[index];
      if (item === undefined) break;
      ops.push(
        labelOperators(format, slotCorner(format, slot), item, itemLinkUrl(origin, item.id)),
      );
      index += 1;
      if (index % LABELS_PER_CHUNK === 0) {
        options.onProgress?.(index, items.length);
        await pause();
        options.signal?.throwIfAborted();
      }
    }
    pages.push({ width: format.pageWidth, height: format.pageHeight, content: ops.join('\n') });
  }
  options.onProgress?.(items.length, items.length);
  return writePdf(pages, {
    title: 'Pilotbin labels',
    ...(options.deflate === undefined ? {} : { deflate: options.deflate }),
  });
}

/** The saved file's name: Pilotbin-labels-<YYYY-MM-DD>.pdf, in the person's own date. */
export function labelsFileName(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `Pilotbin-labels-${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.pdf`;
}
