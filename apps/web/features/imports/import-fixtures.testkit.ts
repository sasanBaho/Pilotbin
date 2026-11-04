import type {
  ImportJobDoc,
  ImportPreviewRow,
  ImportPreviewSummary,
  ImportSheetPreviewDoc,
  ImportSheetSummary,
} from '@pilotbin/shared';

/** Synthetic import documents for the screens' tests (D-159); never real data. */
export const JOB_ID = 'JobJobJobJobJobJob01';

export const tsAt = (ms: number) => ({
  toMillis: () => ms,
  seconds: Math.floor(ms / 1000),
  nanoseconds: 0,
});

export function summaryFixture(counts: Partial<ImportPreviewSummary> = {}): ImportPreviewSummary {
  return {
    new: 0,
    updated: 0,
    unchanged: 0,
    problem: 0,
    quantityChanges: 0,
    newReferences: { category: [], supplier: [], location: [] },
    docs: {
      new: counts.new === undefined ? 0 : Math.ceil(counts.new / 50),
      updated: counts.updated === undefined ? 0 : Math.ceil(counts.updated / 50),
      unchanged: counts.unchanged === undefined ? 0 : Math.ceil(counts.unchanged / 50),
      problem: counts.problem === undefined ? 0 : Math.ceil(counts.problem / 50),
    },
    rowsRead: 0,
    columns: ['Name', 'SKU', 'Qty', 'Unit'],
    emptyFormulaCells: 0,
    planRoom: 1000,
    reportRows: counts.problem ?? 0,
    reportTruncated: false,
    ...counts,
  };
}

export function sheetFixture(extra: Partial<ImportSheetSummary> = {}): ImportSheetSummary {
  return {
    name: 'Stock',
    rows: 4,
    columns: 4,
    headerRow: 1,
    emptyFormulaCells: 0,
    previewed: true,
    ...extra,
  };
}

export const SHEET_ROWS: ImportSheetPreviewDoc['rows'] = [
  { rowNo: 1, cells: ['Name', 'SKU', 'Qty', 'Unit'] },
  { rowNo: 2, cells: ['Primer 1 L', 'PR-1', 12, 'each'] },
  { rowNo: 3, cells: ['Gloves', 'GL-1', '1,500', 'box'] },
  { rowNo: 4, cells: ['Tape', null, 3, 'roll'] },
];

export function sheetDocFixture(extra: Partial<ImportSheetPreviewDoc> = {}): ImportSheetPreviewDoc {
  return { kind: 'sheet', sheetIndex: 0, sheetName: 'Stock', rows: SHEET_ROWS, ...extra };
}

export function jobFixture(extra: Partial<ImportJobDoc> = {}): ImportJobDoc {
  return {
    status: 'needs_mapping',
    file: { name: 'stock.xlsx', sizeBytes: 2048, kind: 'xlsx' },
    sheets: [sheetFixture()],
    createdBy: 'uidManager00000000000000000',
    createdByName: 'Sam Lee',
    createdAt: tsAt(Date.UTC(2026, 10, 4, 14, 2)),
    updatedAt: tsAt(Date.UTC(2026, 10, 4, 14, 2)),
    expiresAt: tsAt(Date.UTC(2026, 10, 5, 14, 2)),
    ...extra,
  };
}

export function rowFixture(extra: Partial<ImportPreviewRow> = {}): ImportPreviewRow {
  return {
    rowNo: 2,
    cells: [
      { column: 0, value: 'Primer 1 L' },
      { column: 1, value: 'PR-1' },
    ],
    changes: [],
    problems: [],
    ...extra,
  };
}
