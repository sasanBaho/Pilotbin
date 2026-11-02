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

/**
 * The problem report as the preview stores it (D-144): `buildProblemReport`'s lines, stopping
 * before the CSV passes `maxBytes` (the download returns it in one response, §17 Q10). When rows
 * are left out, a last line says how many, so the report never pretends to be whole.
 */
export function boundedProblemReport({
  headers,
  rows,
  maxBytes,
}: {
  headers: readonly ImportCell[];
  rows: readonly ProblemReportRow[];
  maxBytes: number;
}): { csv: string; rows: number; truncated: boolean } {
  const withProblems = rows.filter((row) => row.problems.length > 0);
  const width = Math.max(headers.length, ...withProblems.map((row) => row.cells.length));
  const line = (fields: readonly string[]) => fields.map(csvField).join(',');
  const lineOf = (row: ProblemReportRow) =>
    line([
      String(row.rowNo),
      ...Array.from({ length: width }, (_, i) => cellText(row.cells[i] ?? null)),
      row.problems.map(rowProblemText).join(' '),
    ]);
  const head = `\uFEFF${line([
    'Row',
    ...Array.from({ length: width }, (_, i) => cellText(headers[i] ?? null)),
    'Problem',
  ])}\r\n`;
  const note = (left: number) =>
    `${line([
      '',
      `${String(left)} more row${left === 1 ? '' : 's'} with problems aren’t listed: the report is limited in size. Fix these and run the preview again.`,
    ])}\r\n`;
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  // Room for the closing note, whatever its count.
  const budget = maxBytes - bytes(note(withProblems.length));
  let csv = head;
  let size = bytes(head);
  let kept = 0;
  for (const row of withProblems) {
    const next = `${lineOf(row)}\r\n`;
    const length = bytes(next);
    if (size + length > budget) break;
    csv += next;
    size += length;
    kept += 1;
  }
  const truncated = kept < withProblems.length;
  return { csv: truncated ? csv + note(withProblems.length - kept) : csv, rows: kept, truncated };
}
