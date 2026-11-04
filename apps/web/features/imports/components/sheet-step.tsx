'use client';

import {
  cellText,
  columnLetter,
  type ImportSheetPreviewDoc,
  type ImportSheetSummary,
} from '@pilotbin/shared';

import { SelectField } from '../../../components/ui/select-field';
import { IMPORT_TEXT } from '../import-text';

const SHOWN_ROWS = 10;
const SHOWN_COLUMNS = 8;

/**
 * The Sheet step (D-159 §5.2): the sheet picker (with more than one), the first rows with the
 * heading row marked, and "My headings are in row [n]". The table scrolls sideways inside its own
 * box, never the page. A sheet past the first ten has no stored rows.
 */
export function SheetStep({
  sheets,
  sheetName,
  headerRow,
  rows,
  onSheet,
  onHeaderRow,
}: {
  sheets: readonly ImportSheetSummary[];
  sheetName: string;
  headerRow: number;
  /** The sheet's first rows; null while loading or when it has none stored. */
  rows: ImportSheetPreviewDoc['rows'] | null;
  onSheet: (name: string) => void;
  onHeaderRow: (row: number) => void;
}) {
  const sheet = sheets.find((s) => s.name === sheetName);
  const shown = (rows ?? []).slice(0, SHOWN_ROWS);
  const width = Math.min(SHOWN_COLUMNS, Math.max(0, ...shown.map((r) => r.cells.length)));
  const rowNumbers = Array.from({ length: 20 }, (_, i) => i + 1);

  return (
    <div className="flex flex-col gap-4">
      {sheets.length > 1 ? (
        <SelectField
          label={IMPORT_TEXT.sheet.picker}
          value={sheetName}
          onChange={(event) => {
            onSheet(event.target.value);
          }}
        >
          {sheets.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
              {IMPORT_TEXT.sheet.rows(s.rows)}
            </option>
          ))}
        </SelectField>
      ) : null}
      {sheet !== undefined && sheet.emptyFormulaCells > 0 ? (
        <p className="rounded-control bg-info-bg px-4 py-3 text-info-fg">
          {IMPORT_TEXT.sheet.formulas(sheet.emptyFormulaCells)}
        </p>
      ) : null}
      <div className="max-w-56">
        <SelectField
          label={IMPORT_TEXT.sheet.headerRow}
          value={String(headerRow)}
          onChange={(event) => {
            onHeaderRow(Number(event.target.value));
          }}
        >
          {rowNumbers.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </SelectField>
      </div>
      {sheet !== undefined && !sheet.previewed ? (
        <p className="text-fg-muted">{IMPORT_TEXT.sheet.noPreview}</p>
      ) : rows === null ? (
        <p role="status" className="text-fg-muted">
          Loading…
        </p>
      ) : (
        // Scrolls sideways on its own, so it is a labelled stop for keyboard scrolling.
        <div
          role="region"
          aria-label={IMPORT_TEXT.sheet.firstRows}
          tabIndex={0}
          className="overflow-x-auto rounded-card border border-border bg-surface"
        >
          <table className="w-full min-w-max text-sm">
            <caption className="sr-only">{IMPORT_TEXT.sheet.firstRows}</caption>
            <thead className="bg-surface-sunken text-xs font-extrabold text-fg-muted">
              <tr>
                <th scope="col" className="px-3 py-2 text-left">
                  <span className="sr-only">Row</span>
                </th>
                {Array.from({ length: width }, (_, i) => (
                  <th key={i} scope="col" className="px-3 py-2 text-left">
                    {columnLetter(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {shown.map((row) => {
                const isHeader = row.rowNo === headerRow;
                return (
                  <tr key={row.rowNo} className={isHeader ? 'bg-attention-tint font-bold' : ''}>
                    <th scope="row" className="px-3 py-2 text-left text-fg-muted">
                      {row.rowNo}
                      {isHeader ? (
                        <span className="ml-2 rounded-full bg-attention px-2 py-0.5 text-xs text-on-attention">
                          {IMPORT_TEXT.sheet.headings}
                        </span>
                      ) : null}
                    </th>
                    {Array.from({ length: width }, (_, i) => (
                      <td key={i} className="max-w-48 truncate px-3 py-2 text-fg">
                        {cellText(row.cells[i] ?? null)}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
