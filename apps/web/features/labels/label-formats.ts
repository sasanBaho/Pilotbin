/**
 * The label formats (D-179 §5, owner: Avery 5160 sheets and a single 2 × 1 in label). All
 * measures in PDF points (72 per inch), page origin at the bottom left as PDF has it.
 */
const INCH = 72;

export type LabelFormatId = 'avery5160' | 'single2x1';

export interface LabelFormat {
  id: LabelFormatId;
  pageWidth: number;
  pageHeight: number;
  columns: number;
  rows: number;
  labelWidth: number;
  labelHeight: number;
  /** From the page's left edge to the first column's left edge. */
  left: number;
  /** From the page's top edge to the first row's top edge. */
  top: number;
  columnPitch: number;
  rowPitch: number;
  /** White space kept inside every label edge, for a printer that's slightly off. */
  inset: number;
  nameSize: number;
  nameLines: number;
  skuSize: number;
}

export const LABEL_FORMATS: Record<LabelFormatId, LabelFormat> = {
  // Avery 5160 / 8160 and compatibles: Letter, 3 × 10 labels of 2⅝ × 1 in (Avery's template).
  avery5160: {
    id: 'avery5160',
    pageWidth: 8.5 * INCH,
    pageHeight: 11 * INCH,
    columns: 3,
    rows: 10,
    labelWidth: 2.625 * INCH,
    labelHeight: 1 * INCH,
    left: 0.1875 * INCH,
    top: 0.5 * INCH,
    columnPitch: 2.75 * INCH,
    rowPitch: 1 * INCH,
    inset: 0.06 * INCH,
    nameSize: 9,
    nameLines: 2,
    skuSize: 7.5,
  },
  // One 2 × 1 in label per page, for thermal label printers.
  single2x1: {
    id: 'single2x1',
    pageWidth: 2 * INCH,
    pageHeight: 1 * INCH,
    columns: 1,
    rows: 1,
    labelWidth: 2 * INCH,
    labelHeight: 1 * INCH,
    left: 0,
    top: 0,
    columnPitch: 2 * INCH,
    rowPitch: 1 * INCH,
    inset: 0.06 * INCH,
    // Narrower text beside the code, so a third line.
    nameSize: 8,
    nameLines: 3,
    skuSize: 7,
  },
};

export const labelsPerPage = (format: LabelFormat) => format.columns * format.rows;

/** A label's top-left corner on its page, for slot 0… (row by row, left to right). */
export function slotCorner(format: LabelFormat, slot: number): { x: number; y: number } {
  const column = slot % format.columns;
  const row = Math.floor(slot / format.columns);
  return {
    x: format.left + column * format.columnPitch,
    y: format.pageHeight - format.top - row * format.rowPitch,
  };
}

/**
 * Which slots each page uses, for `count` labels starting at label `startAt` (1-based) on the
 * first page, so a part-used sheet can be finished. Later pages start at slot 0.
 */
export function pageSlots(format: LabelFormat, count: number, startAt = 1): number[][] {
  const perPage = labelsPerPage(format);
  const first = Math.min(Math.max(Math.trunc(startAt), 1), perPage) - 1;
  const pages: number[][] = [];
  let slot = first;
  let page: number[] = [];
  for (let i = 0; i < count; i += 1) {
    page.push(slot);
    slot += 1;
    if (slot === perPage) {
      pages.push(page);
      page = [];
      slot = 0;
    }
  }
  if (page.length > 0) pages.push(page);
  return pages;
}
