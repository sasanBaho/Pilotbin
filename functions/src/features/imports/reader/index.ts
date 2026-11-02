import {
  detectHeaderRow,
  IMPORT_HEADER_SCAN_ROWS,
  importCaps,
  type ImportCell,
} from '@pilotbin/shared';

import { createReadBudget, type ReadBudget } from './budget';
import { readCsv } from './csv';
import { ImportReadError } from './read-error';
import { sniffBytes } from './sniff';
import { readSheet, readWorkbook, type ImportSheetRow } from './xlsx';
import { openZip } from './zip';

export { createReadBudget, type ReadBudget } from './budget';
export { ImportReadError } from './read-error';
export type { ImportSheetRow } from './xlsx';

/** The overview reads the first 20 rows of at most this many sheets (D-133 §4). */
export const PREVIEW_SHEETS = 10;

export type ImportFileFormat = 'xlsx' | 'csv';

/** The caps a read applies: the plan's, never above the hard ceilings (§17 Q1). */
export interface ImportReadCaps {
  fileBytes: number;
  rows: number;
}

export function importReadCaps(plan: {
  maxImportFileMb?: number;
  maxImportRows?: number;
}): ImportReadCaps {
  const caps = importCaps(plan);
  return { fileBytes: caps.fileMb * 1024 * 1024, rows: caps.rows };
}

export interface ImportSheetSummary {
  name: string;
  /**
   * Estimated rows and columns: an xlsx sheet's own `<dimension>` (null when it has none, shown as
   * unknown); a CSV's, counted.
   */
  rows: number | null;
  columns: number | null;
  /** The first 20 rows (index 0 is row 1), each from column A; null past the first 10 sheets. */
  preview: ImportCell[][] | null;
  /** The detected header row (0-based) in `preview`; null without a preview. */
  headerRow: number | null;
  /** Formula cells with no stored value in the rows read, read as empty. */
  emptyFormulaCells: number;
}

export interface ImportFileOverview {
  format: ImportFileFormat;
  sheets: ImportSheetSummary[];
}

export interface ImportSheetData {
  format: ImportFileFormat;
  sheetName: string;
  /** Rows with values, with their row numbers in the sheet. */
  rows: ImportSheetRow[];
  /** The widest row, in columns. */
  columns: number;
  /** Formula cells with no stored value, read as empty (the screens say how many). */
  emptyFormulaCells: number;
}

interface ReadInput {
  /** What the job says the file is; the bytes decide (D-133 §3). */
  kind: ImportFileFormat;
  caps: ImportReadCaps;
  budget?: ReadBudget;
}

/**
 * What a file is (D-133 §3): a ZIP is read as xlsx; a compound file is an old `.xls`
 * (`IMPORT_FILE_TYPE`) or a password-protected xlsx (`IMPORT_FILE_PROTECTED`); anything else
 * declared as xlsx is not one (`IMPORT_FILE_TYPE`), and as CSV is read as text.
 */
function formatOf(bytes: Buffer, { kind, caps }: ReadInput): ImportFileFormat {
  if (bytes.length > caps.fileBytes)
    throw new ImportReadError('IMPORT_FILE_TOO_LARGE', 'file_size');
  if (bytes.length === 0) throw new ImportReadError('IMPORT_FILE_UNREADABLE', 'empty');
  switch (sniffBytes(bytes)) {
    case 'zip':
      return 'xlsx';
    case 'ole_encrypted':
      throw new ImportReadError('IMPORT_FILE_PROTECTED', 'password');
    case 'ole':
      throw new ImportReadError('IMPORT_FILE_TYPE', 'xls');
    case 'other':
      if (kind === 'xlsx') throw new ImportReadError('IMPORT_FILE_TYPE', 'not_xlsx');
      return 'csv';
  }
}

/** Rows with values a read keeps: the cap, plus the header rows looked through (§3). */
const valueRowsAllowed = (caps: ImportReadCaps) => caps.rows + IMPORT_HEADER_SCAN_ROWS;

/** Rows 1–20 as a grid, from the rows with values. */
function firstRows(rows: readonly ImportSheetRow[]): ImportCell[][] {
  const grid: ImportCell[][] = Array.from({ length: IMPORT_HEADER_SCAN_ROWS }, () => []);
  for (const row of rows) if (row.rowNo <= IMPORT_HEADER_SCAN_ROWS) grid[row.rowNo - 1] = row.cells;
  while (grid.length > 0 && (grid.at(-1)?.length ?? 0) === 0) grid.pop();
  return grid;
}

/**
 * The file's overview for the Sheet step (D-133 §4 `startParse`): each sheet (at most 50) with its
 * estimated size; the first 20 rows of the first 10, with the detected header row. Never more than
 * those rows is read from a sheet. Throws `ImportReadError` with the refusal's code.
 */
export async function inspectImportFile(
  bytes: Buffer,
  input: ReadInput,
): Promise<ImportFileOverview> {
  const budget = input.budget ?? createReadBudget();
  if (formatOf(bytes, input) === 'csv') {
    const csv = readCsv(bytes, valueRowsAllowed(input.caps), budget);
    const preview = firstRows(csv.rows);
    return {
      format: 'csv',
      sheets: [
        {
          name: 'CSV',
          rows: csv.rows.at(-1)?.rowNo ?? 0,
          columns: csv.columns,
          preview,
          headerRow: detectHeaderRow(preview),
          emptyFormulaCells: 0,
        },
      ],
    };
  }
  const zip = await openZip(bytes, budget);
  try {
    const workbook = await readWorkbook(zip, budget);
    const sheets: ImportSheetSummary[] = [];
    for (const [index, sheet] of workbook.sheets.entries()) {
      const previewed = index < PREVIEW_SHEETS;
      const read = await readSheet(
        zip,
        workbook,
        sheet,
        previewed
          ? { stopAfterRow: IMPORT_HEADER_SCAN_ROWS, maxValueRows: IMPORT_HEADER_SCAN_ROWS }
          : { stopAtData: true, maxValueRows: 0 },
        budget,
      );
      const preview = previewed ? firstRows(read.rows) : null;
      sheets.push({
        name: sheet.name,
        rows: read.dimension?.rows ?? null,
        columns: read.dimension?.columns ?? null,
        preview,
        headerRow: preview === null ? null : detectHeaderRow(preview),
        emptyFormulaCells: read.emptyFormulaCells,
      });
    }
    return { format: 'xlsx', sheets };
  } finally {
    zip.close();
  }
}

/**
 * One sheet's rows with values, for the preview (D-133 §6 `runPreview`): the named sheet of an
 * xlsx (the first when no name is given), or the CSV. At most the row cap plus the 20 header rows
 * with values; more is `IMPORT_TOO_MANY_ROWS`. A sheet name the file doesn't have is
 * `IMPORT_FILE_UNREADABLE` (`sheet_missing`).
 */
export async function readImportSheet(
  bytes: Buffer,
  input: ReadInput & { sheetName?: string },
): Promise<ImportSheetData> {
  const budget = input.budget ?? createReadBudget();
  const allowed = valueRowsAllowed(input.caps);
  if (formatOf(bytes, input) === 'csv') {
    const csv = readCsv(bytes, allowed, budget);
    return {
      format: 'csv',
      sheetName: 'CSV',
      rows: csv.rows,
      columns: csv.columns,
      emptyFormulaCells: 0,
    };
  }
  const zip = await openZip(bytes, budget);
  try {
    const workbook = await readWorkbook(zip, budget);
    const sheet =
      input.sheetName === undefined
        ? workbook.sheets[0]
        : workbook.sheets.find((s) => s.name === input.sheetName);
    if (sheet === undefined) throw new ImportReadError('IMPORT_FILE_UNREADABLE', 'sheet_missing');
    const read = await readSheet(zip, workbook, sheet, { maxValueRows: allowed }, budget);
    return {
      format: 'xlsx',
      sheetName: sheet.name,
      rows: read.rows,
      columns: read.columns,
      emptyFormulaCells: read.emptyFormulaCells,
    };
  } finally {
    zip.close();
  }
}
