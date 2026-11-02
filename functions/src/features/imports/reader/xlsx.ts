import { IMPORT_MAX_COLUMNS, IMPORT_SHEET_NAME_MAX, type ImportCell } from '@pilotbin/shared';

import type { ReadBudget } from './budget';
import { CELL_MAX_CHARS, cleanCellText } from './cell-text';
import { ImportReadError, unsafe } from './read-error';
import { parseXmlPart, StopXml } from './xml';
import type { ZipPackage } from './zip';

/** D-133 §3: one sheet part, or the shared strings, at most 50 MB; every other part 5 MB. */
export const SHEET_PART_MAX_BYTES = 50 * 1024 * 1024;
export const SMALL_PART_MAX_BYTES = 5 * 1024 * 1024;
/** Sheets listed (§3). */
export const MAX_SHEETS = 50;
/** Excel's own last row. */
const MAX_ROW_NUMBER = 1_048_576;

const unreadable = (reason: string) => new ImportReadError('IMPORT_FILE_UNREADABLE', reason);

export interface XlsxSheetRef {
  name: string;
  part: string;
}

export interface XlsxWorkbook {
  sheets: XlsxSheetRef[];
  date1904: boolean;
  /** The shared strings, already cleaned (null for an empty string). */
  sharedStrings: Array<string | null>;
  /** Per cell style (`s`): whether its number format shows a date. */
  dateStyles: boolean[];
}

/** One row with values: its number in the sheet, and its cells from column A. */
export interface ImportSheetRow {
  rowNo: number;
  cells: ImportCell[];
}

export interface XlsxSheetRead {
  rows: ImportSheetRow[];
  /** From the sheet's own `<dimension>`, which it may state wrongly; null when absent. */
  dimension: { rows: number; columns: number } | null;
  /** The widest row read, in columns. */
  columns: number;
  /** Formula cells with no stored value, read as empty (owner at slice 2). */
  emptyFormulaCells: number;
}

/** "AB" → 27 (0-based). */
function columnIndex(letters: string): number {
  let n = 0;
  for (const c of letters) n = n * 26 + (c.charCodeAt(0) - 64);
  return n - 1;
}

/** "C12" → { column: 2, row: 12 }; anything else is not a cell reference. */
function cellRef(ref: string): { column: number; row: number } | null {
  const match = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (match === null) return null;
  return { column: columnIndex(match[1] ?? ''), row: Number(match[2]) };
}

/** OOXML escapes characters XML can't hold as `_xHHHH_`. */
const unescapeOoxml = (text: string) =>
  text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** A part path from a relationship's target, relative to the part's folder; never outside the package. */
function resolvePart(folder: string, target: string): string {
  const parts = (target.startsWith('/') ? target.slice(1) : `${folder}/${target}`).split('/');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) throw unsafe('xlsx_path');
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

const folderOf = (part: string) => part.slice(0, Math.max(0, part.lastIndexOf('/')));
const relsOf = (part: string) => {
  const folder = folderOf(part);
  const file = part.slice(part.lastIndexOf('/') + 1);
  return `${folder === '' ? '' : `${folder}/`}_rels/${file}.rels`;
};

interface Relationship {
  id: string;
  type: string;
  target: string;
}

/**
 * A relationships part. Any relationship with `TargetMode="External"` refuses the file: at the
 * package and workbook levels that is an external link, a DDE source or an attached template
 * (D-133 §3). Sheets' own relationships (their hyperlinks) are never read (owner at slice 2).
 */
async function readRelationships(
  zip: ZipPackage,
  part: string,
  budget: ReadBudget,
): Promise<Relationship[]> {
  const rels: Relationship[] = [];
  await parseXmlPart(
    zip.read(part, SMALL_PART_MAX_BYTES),
    {
      open: (name, a) => {
        if (name !== 'Relationship') return;
        if ((a['TargetMode'] ?? '').toLowerCase() === 'external') throw unsafe('external_links');
        rels.push({ id: a['Id'] ?? '', type: a['Type'] ?? '', target: a['Target'] ?? '' });
      },
    },
    budget,
  );
  return rels;
}

const relOfType = (rels: Relationship[], type: string) =>
  rels.filter((rel) => rel.type.toLowerCase().endsWith(`/${type.toLowerCase()}`));

/**
 * The workbook (D-133 §3): refused for macros (`vbaProject.bin`, a macro-enabled content type)
 * and external links (`xl/externalLinks/`, any external relationship); then its sheets, the 1904
 * date system, the shared strings and which styles are dates. Only `[Content_Types].xml`, the
 * package and workbook relationships, `workbook.xml`, `sharedStrings.xml` and `styles.xml` are
 * read here.
 */
export async function readWorkbook(zip: ZipPackage, budget: ReadBudget): Promise<XlsxWorkbook> {
  const lower = zip.names.map((name) => name.toLowerCase());
  if (lower.some((name) => name.endsWith('vbaproject.bin'))) {
    throw new ImportReadError('IMPORT_FILE_TYPE', 'macros');
  }
  if (lower.some((name) => name.startsWith('xl/externallinks/'))) throw unsafe('external_links');
  if (!zip.has('[Content_Types].xml') || !zip.has('_rels/.rels')) throw unreadable('no_workbook');

  await parseXmlPart(
    zip.read('[Content_Types].xml', SMALL_PART_MAX_BYTES),
    {
      open: (name, a) => {
        if (
          (name === 'Override' || name === 'Default') &&
          /macroenabled/i.test(a['ContentType'] ?? '')
        ) {
          throw new ImportReadError('IMPORT_FILE_TYPE', 'macros');
        }
      },
    },
    budget,
  );

  const root = await readRelationships(zip, '_rels/.rels', budget);
  const office = relOfType(root, 'officeDocument')[0];
  if (office === undefined) throw unreadable('no_workbook');
  const workbookPart = resolvePart('', office.target);
  if (!zip.has(workbookPart)) throw unreadable('no_workbook');
  const folder = folderOf(workbookPart);
  const rels = zip.has(relsOf(workbookPart))
    ? await readRelationships(zip, relsOf(workbookPart), budget)
    : [];
  const worksheets = new Map(
    relOfType(rels, 'worksheet').map((rel) => [rel.id, resolvePart(folder, rel.target)]),
  );

  const sheets: XlsxSheetRef[] = [];
  let date1904 = false;
  await parseXmlPart(
    zip.read(workbookPart, SMALL_PART_MAX_BYTES),
    {
      open: (name, a) => {
        if (name === 'workbookPr') date1904 = /^(1|true)$/i.test(a['date1904'] ?? '');
        if (name !== 'sheet' || sheets.length >= MAX_SHEETS) return;
        // The relationship ID is the `id` attribute in the relationships namespace (`r:id`).
        const idKey = Object.keys(a).find((key) => key.includes(':') && key.endsWith(':id'));
        const part = worksheets.get(idKey === undefined ? '' : (a[idKey] ?? ''));
        const sheetName = a['name'] ?? '';
        // Excel allows 31 characters; far longer is not from a spreadsheet program (D-143).
        if (sheetName.length > IMPORT_SHEET_NAME_MAX) throw unsafe('sheet_name');
        // Chart sheets and dialog sheets have no cells: not listed.
        if (part !== undefined && zip.has(part)) sheets.push({ name: sheetName, part });
      },
    },
    budget,
  );
  if (sheets.length === 0) throw unreadable('no_sheets');

  const sharedPart = relOfType(rels, 'sharedStrings')[0];
  const stylesPart = relOfType(rels, 'styles')[0];
  return {
    sheets,
    date1904,
    sharedStrings:
      sharedPart === undefined
        ? []
        : await readSharedStrings(zip, resolvePart(folder, sharedPart.target), budget),
    dateStyles:
      stylesPart === undefined
        ? []
        : await readDateStyles(zip, resolvePart(folder, stylesPart.target), budget),
  };
}

/**
 * The shared strings (`<si>`): each its plain `<t>`, or its rich runs' `<t>` joined; phonetic runs
 * (`<rPh>`) are left out. A string longer than Excel allows refuses the file as soon as it passes
 * the limit; at most 2,001 characters of each are kept.
 */
async function readSharedStrings(
  zip: ZipPackage,
  part: string,
  budget: ReadBudget,
): Promise<Array<string | null>> {
  if (!zip.has(part)) return [];
  const strings: Array<string | null> = [];
  let inPhonetic = 0;
  let inText = false;
  let text = '';
  await parseXmlPart(
    zip.read(part, SHEET_PART_MAX_BYTES),
    {
      open: (name) => {
        if (name === 'si') text = '';
        else if (name === 'rPh') inPhonetic += 1;
        else if (name === 't' && inPhonetic === 0) inText = true;
      },
      text: (chunk) => {
        if (!inText) return;
        text += chunk;
        if (text.length > CELL_MAX_CHARS * 2) throw unsafe('cell_too_long');
      },
      close: (name) => {
        if (name === 't') inText = false;
        else if (name === 'rPh') inPhonetic -= 1;
        else if (name === 'si') strings.push(cleanCellText(unescapeOoxml(text), budget));
      },
    },
    budget,
  );
  return strings;
}

/** Excel's built-in date and date-time formats. */
const BUILT_IN_DATES = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51,
  52, 53, 54, 55, 56, 57, 58,
]);

/**
 * Whether a number format shows a date: built-in date formats, or a custom code with a day or a
 * year outside quoted text, brackets and escapes ("yyyy-mm-dd", "d mmm"). A time alone ("h:mm")
 * is not a date.
 */
export function isDateFormat(id: number, code: string | undefined): boolean {
  if (BUILT_IN_DATES.has(id)) return true;
  if (code === undefined) return false;
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*]/g, '')
    .replace(/\\./g, '')
    .replace(/[_*]./g, '');
  return /[dy]/i.test(bare);
}

/** `styles.xml`: the custom number formats, and each cell style's (`cellXfs`) format. */
async function readDateStyles(
  zip: ZipPackage,
  part: string,
  budget: ReadBudget,
): Promise<boolean[]> {
  if (!zip.has(part)) return [];
  const codes = new Map<number, string>();
  const styles: number[] = [];
  let inCellXfs = false;
  await parseXmlPart(
    zip.read(part, SMALL_PART_MAX_BYTES),
    {
      open: (name, a) => {
        if (name === 'numFmt') codes.set(Number(a['numFmtId']), a['formatCode'] ?? '');
        else if (name === 'cellXfs') inCellXfs = true;
        else if (name === 'xf' && inCellXfs) styles.push(Number(a['numFmtId'] ?? 0));
      },
      close: (name) => {
        if (name === 'cellXfs') inCellXfs = false;
      },
    },
    budget,
  );
  return styles.map((id) => isDateFormat(id, codes.get(id)));
}

/**
 * An Excel date serial as its calendar date (the time of day dropped). The 1900 system counts
 * Excel's nonexistent 1900-02-29 (serial 60), which is not a date; dates outside 1900–9999 stay
 * numbers.
 */
export function serialToDate(serial: number, date1904: boolean): { date: string } | null {
  const days = Math.floor(serial);
  let ms: number;
  if (date1904) ms = Date.UTC(1904, 0, 1) + days * 86_400_000;
  else if (days < 1 || days === 60) return null;
  else ms = Date.UTC(1899, 11, days < 60 ? 31 : 30) + days * 86_400_000;
  const iso = new Date(ms).toISOString();
  const year = Number(iso.slice(0, 4));
  return year >= 1900 && year <= 9999 ? { date: iso.slice(0, 10) } : null;
}

export interface SheetReadOptions {
  /** Stop after this sheet row (the overview's first 20 rows). */
  stopAfterRow?: number;
  /** Stop where the cells begin: only the sheet's `<dimension>` is wanted. */
  stopAtData?: boolean;
  /** Rows with values allowed before `IMPORT_TOO_MANY_ROWS`. */
  maxValueRows: number;
}

/**
 * One sheet's rows with values (D-133 §3), as it inflates:
 * - **formulas are never evaluated:** the cached value is read, and a formula with none is empty
 *   and counted;
 * - an error cell (`#N/A`, `#REF!`) is its error text, never empty (owner at slice 2);
 * - shared strings by a checked index; inline strings; booleans; numbers, as dates where the
 *   cell's format is a date;
 * - merged cells: only the top-left cell has the value, as Excel stores it;
 * - a value past column 50, or more rows with values than allowed, refuses the file; empty but
 *   formatted cells don't count.
 */
export async function readSheet(
  zip: ZipPackage,
  workbook: XlsxWorkbook,
  sheet: XlsxSheetRef,
  options: SheetReadOptions,
  budget: ReadBudget,
): Promise<XlsxSheetRead> {
  const rows: ImportSheetRow[] = [];
  let dimension: XlsxSheetRead['dimension'] = null;
  let columns = 0;
  let emptyFormulaCells = 0;

  let rowNo = 0;
  let cells: ImportCell[] = [];
  let column = -1;
  let type = '';
  let style = 0;
  let hasFormula = false;
  let value = '';
  let inline = '';
  let collecting: 'value' | 'inline' | null = null;
  let inInline = false;
  let inPhonetic = 0;

  const fail = (reason: string) => unsafe(reason);
  const cellValue = (): ImportCell => {
    switch (type) {
      case 's': {
        const index = value.trim();
        if (!/^\d+$/.test(index) || Number(index) >= workbook.sharedStrings.length) {
          throw fail('shared_string_index');
        }
        return workbook.sharedStrings[Number(index)] ?? null;
      }
      case 'inlineStr':
        return cleanCellText(unescapeOoxml(inline), budget);
      case 'str':
      case 'e':
        return cleanCellText(unescapeOoxml(value), budget);
      case 'b':
        return value === '1' ? true : value === '0' ? false : cleanCellText(value, budget);
      case 'd':
        return /^\d{4}-\d{2}-\d{2}/.test(value)
          ? { date: value.slice(0, 10) }
          : cleanCellText(value, budget);
      default: {
        const text = value.trim();
        if (text === '') return null;
        const number = Number(text);
        if (!Number.isFinite(number)) return cleanCellText(text, budget);
        if (workbook.dateStyles[style] === true)
          return serialToDate(number, workbook.date1904) ?? number;
        return number;
      }
    }
  };

  await parseXmlPart(
    zip.read(sheet.part, SHEET_PART_MAX_BYTES),
    {
      open: (name, a) => {
        switch (name) {
          case 'dimension': {
            const [, end] = (a['ref'] ?? '').split(':');
            const last = cellRef(end ?? a['ref'] ?? '');
            if (last !== null) dimension = { rows: last.row, columns: last.column + 1 };
            break;
          }
          case 'sheetData':
            if (options.stopAtData === true) throw new StopXml();
            break;
          case 'row': {
            const next = a['r'] === undefined ? rowNo + 1 : Number(a['r']);
            if (!Number.isInteger(next) || next <= rowNo || next > MAX_ROW_NUMBER)
              throw fail('xlsx_row');
            if (options.stopAfterRow !== undefined && next > options.stopAfterRow)
              throw new StopXml();
            rowNo = next;
            cells = [];
            column = -1;
            break;
          }
          case 'c': {
            const ref = a['r'] === undefined ? null : cellRef(a['r']);
            if (a['r'] !== undefined && (ref === null || ref.row !== rowNo))
              throw fail('xlsx_cell_ref');
            const next = ref === null ? column + 1 : ref.column;
            if (next <= column) throw fail('xlsx_cell_ref');
            column = next;
            type = a['t'] ?? 'n';
            style = Number(a['s'] ?? 0);
            hasFormula = false;
            value = '';
            inline = '';
            break;
          }
          case 'f':
            hasFormula = true;
            break;
          case 'v':
            collecting = 'value';
            break;
          case 'is':
            inInline = true;
            break;
          case 'rPh':
            inPhonetic += 1;
            break;
          case 't':
            if (inInline && inPhonetic === 0) collecting = 'inline';
            break;
        }
      },
      text: (chunk) => {
        if (collecting === 'value') value += chunk;
        else if (collecting === 'inline') inline += chunk;
        else return;
        if (value.length + inline.length > CELL_MAX_CHARS * 2) throw fail('cell_too_long');
      },
      close: (name) => {
        switch (name) {
          case 'v':
          case 't':
            collecting = null;
            break;
          case 'is':
            inInline = false;
            break;
          case 'rPh':
            inPhonetic -= 1;
            break;
          case 'c': {
            // A formula without a stored value: never evaluated, read as empty, and counted.
            if (hasFormula && value === '' && type !== 'inlineStr') {
              emptyFormulaCells += 1;
              break;
            }
            const cell = cellValue();
            if (cell === null) break;
            if (column >= IMPORT_MAX_COLUMNS) {
              throw new ImportReadError('IMPORT_TOO_MANY_COLUMNS', 'columns');
            }
            while (cells.length < column) cells.push(null);
            cells[column] = cell;
            break;
          }
          case 'row':
            if (cells.length > 0) {
              rows.push({ rowNo, cells });
              columns = Math.max(columns, cells.length);
              if (rows.length > options.maxValueRows) {
                throw new ImportReadError('IMPORT_TOO_MANY_ROWS', 'rows');
              }
            }
            break;
        }
      },
    },
    budget,
  );
  return { rows, dimension, columns, emptyFormulaCells };
}
