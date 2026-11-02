import { cellText, type ImportCell } from './cells';
import { rowProblemText, type RowProblem } from './problems';

/**
 * A cell a spreadsheet might run as a formula (SECURITY §6.5, §11): text starting with `=`, `+`,
 * `-`, `@`, a tab or a carriage return gets a `'` in front, so Excel and Sheets show it as text.
 * Every cell of the report goes through this, the original cells included: an import file can hold
 * `=HYPERLINK(…)` or `=cmd|…`.
 */
export function neutralizeCell(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

/** One CSV field: neutralized, then quoted when it holds a comma, a quote or a line break. */
export function csvField(text: string): string {
  const safe = neutralizeCell(text);
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export interface ProblemReportRow {
  /** The row's number in the sheet, as the spreadsheet shows it. */
  rowNo: number;
  /** The row's cells as read. */
  cells: readonly ImportCell[];
  problems: readonly RowProblem[];
}

/**
 * The problem report (§6, `problems.csv`): one line per row with problems, holding its row number,
 * its original cells under the file's own headers, and the problems in words. UTF-8 with a BOM
 * (so Excel reads it as UTF-8) and CRLF line ends. Rows without problems are left out.
 */
export function buildProblemReport({
  headers,
  rows,
}: {
  headers: readonly ImportCell[];
  rows: readonly ProblemReportRow[];
}): string {
  const width = Math.max(headers.length, ...rows.map((row) => row.cells.length));
  const line = (fields: readonly string[]) => fields.map(csvField).join(',');
  const lines = [
    line([
      'Row',
      ...Array.from({ length: width }, (_, i) => cellText(headers[i] ?? null)),
      'Problem',
    ]),
    ...rows
      .filter((row) => row.problems.length > 0)
      .map((row) =>
        line([
          String(row.rowNo),
          ...Array.from({ length: width }, (_, i) => cellText(row.cells[i] ?? null)),
          row.problems.map(rowProblemText).join(' '),
        ]),
      ),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
