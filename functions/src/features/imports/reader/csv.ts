import { IMPORT_MAX_COLUMNS, type ImportCell } from '@pilotbin/shared';
import Papa from 'papaparse';

import type { ReadBudget } from './budget';
import { cleanCellText } from './cell-text';
import { ImportReadError, unsafe } from './read-error';
import type { ImportSheetRow } from './xlsx';

/** D-133 §3: a CSV record (quoted line breaks included) at most 64 KB. */
export const CSV_MAX_LINE_CHARS = 64 * 1024;
/** The delimiter is chosen from the first 20 lines. */
const DELIMITER_LINES = 20;

const unreadable = (reason: string) => new ImportReadError('IMPORT_FILE_UNREADABLE', reason);

export interface CsvRead {
  rows: ImportSheetRow[];
  columns: number;
  delimiter: ',' | ';' | '\t';
}

/**
 * CSV text from its bytes (D-133 §3): UTF-8 only, the byte-order mark removed. A UTF-16 or UTF-32
 * mark, a NUL anywhere, or bytes that aren't UTF-8 → unreadable ("save it as CSV UTF-8").
 */
export function decodeCsv(bytes: Buffer): string {
  const [a, b, c, d] = [bytes[0], bytes[1], bytes[2], bytes[3]];
  if (
    (a === 0xfe && b === 0xff) ||
    (a === 0xff && b === 0xfe) ||
    (a === 0 && b === 0 && c === 0xfe && d === 0xff)
  ) {
    throw unreadable('csv_encoding');
  }
  if (bytes.includes(0)) throw unreadable('csv_nul');
  try {
    // A UTF-8 byte-order mark is dropped by the decoder.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw unreadable('csv_encoding');
  }
}

/**
 * Reads a CSV file (D-133 §3): comma, semicolon or tab, chosen from the first 20 lines; quoted
 * line breaks and CRLF allowed; every value text (numbers are read by the import's own rules,
 * in the file's decimal style). A record over 64 KB, or a value over 32,767 characters, refuses
 * the file; a value past column 50, or too many rows with values, too.
 */
export function readCsv(bytes: Buffer, maxValueRows: number, budget: ReadBudget): CsvRead {
  const text = decodeCsv(bytes);
  const sample = text.split(/\r\n|\n|\r/, DELIMITER_LINES).join('\n');
  const guessed = Papa.parse<string[]>(sample, {
    delimitersToGuess: [',', ';', '\t'],
    skipEmptyLines: true,
  }).meta.delimiter;
  const delimiter = guessed === ';' || guessed === '\t' ? guessed : ',';

  const rows: ImportSheetRow[] = [];
  let columns = 0;
  let record = 0;
  let cursor = 0;
  const stopped: { failure: ImportReadError | null } = { failure: null };
  Papa.parse<string[]>(text, {
    delimiter,
    skipEmptyLines: false,
    step: (result, parser) => {
      try {
        record += 1;
        if (record % 256 === 0) budget.check();
        const end = result.meta.cursor;
        if (end - cursor > CSV_MAX_LINE_CHARS) throw unsafe('csv_line');
        cursor = end;
        const cells: ImportCell[] = [];
        result.data.forEach((raw, column) => {
          const cell = cleanCellText(raw, budget);
          if (cell === null) return;
          if (column >= IMPORT_MAX_COLUMNS)
            throw new ImportReadError('IMPORT_TOO_MANY_COLUMNS', 'columns');
          while (cells.length < column) cells.push(null);
          cells[column] = cell;
        });
        if (cells.length === 0) return;
        rows.push({ rowNo: record, cells });
        columns = Math.max(columns, cells.length);
        if (rows.length > maxValueRows) throw new ImportReadError('IMPORT_TOO_MANY_ROWS', 'rows');
      } catch (error) {
        stopped.failure = error instanceof ImportReadError ? error : unsafe('csv_parse');
        parser.abort();
      }
    },
  });
  if (stopped.failure !== null) throw stopped.failure;
  // The last record ends at the end of the text, which the parser may not report as its cursor.
  if (text.length - cursor > CSV_MAX_LINE_CHARS) throw unsafe('csv_line');
  return { rows, columns, delimiter };
}
