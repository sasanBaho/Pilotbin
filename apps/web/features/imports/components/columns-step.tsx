'use client';

import {
  cellText,
  IMPORT_FIELD_TARGETS,
  mappingCanCreate,
  type FieldWithId,
  type ImportSheetPreviewDoc,
  type ImportTarget,
} from '@pilotbin/shared';

import { SelectField } from '../../../components/ui/select-field';
import type { ImportDraft } from '../import-draft';
import { IMPORT_TEXT } from '../import-text';
import { targetLabel } from '../preview-lines';

const SAMPLES = 3;

/**
 * The Columns step (D-159 §5.3): one card per target (the fields, then the active custom
 * fields), each a select of the file's columns with "Don't import" first and up to three sample
 * values under it. A column is used once: chosen elsewhere, it says so and moves here when picked.
 * "Suggested" marks what `suggestMapping` filled and nobody has changed.
 */
export function ColumnsStep({
  draft,
  columnNames,
  rows,
  fields,
  onTarget,
}: {
  draft: ImportDraft;
  columnNames: readonly string[];
  rows: ImportSheetPreviewDoc['rows'] | null;
  fields: readonly FieldWithId[];
  onTarget: (target: ImportTarget, column: number | null) => void;
}) {
  const targets: ImportTarget[] = [
    ...IMPORT_FIELD_TARGETS,
    ...fields.map((f) => `custom:${f.id}` as const),
  ];
  const usedBy = new Map<number, ImportTarget>(
    (Object.entries(draft.mapping) as [ImportTarget, number][]).map(([t, c]) => [c, t]),
  );
  const dataRows = (rows ?? []).filter((row) => row.rowNo > draft.headerRow);
  const samples = (column: number) =>
    dataRows
      .map((row) => cellText(row.cells[column] ?? null))
      .filter((text) => text !== '')
      .slice(0, SAMPLES);

  return (
    <div className="flex flex-col gap-4">
      {mappingCanCreate(draft.mapping) ? null : (
        <p className="rounded-control bg-info-bg px-4 py-3 text-info-fg">
          {IMPORT_TEXT.columns.canOnlyUpdate}
        </p>
      )}
      <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {targets.map((target) => {
          const column = draft.mapping[target];
          const shown = column === undefined ? [] : samples(column);
          const label = targetLabel(target, fields);
          return (
            <li key={target} className="rounded-card border border-border bg-surface p-4">
              <SelectField
                label={label}
                {...(target === 'name' || target === 'unit'
                  ? { hint: IMPORT_TEXT.columns.requiredForNew }
                  : {})}
                labelAside={
                  draft.suggested.includes(target) ? (
                    <span className="rounded-full bg-tint px-2 py-0.5 text-xs font-bold text-tint-fg">
                      {IMPORT_TEXT.columns.suggested}
                    </span>
                  ) : undefined
                }
                value={column === undefined ? '' : String(column)}
                onChange={(event) => {
                  const value = event.target.value;
                  onTarget(target, value === '' ? null : Number(value));
                }}
              >
                <option value="">{IMPORT_TEXT.columns.dontImport}</option>
                {columnNames.map((name, index) => {
                  const other = usedBy.get(index);
                  return (
                    <option key={index} value={index}>
                      {other === undefined || other === target
                        ? name
                        : `${name} (${IMPORT_TEXT.columns.usedFor(targetLabel(other, fields))})`}
                    </option>
                  );
                })}
              </SelectField>
              {shown.length === 0 ? null : (
                <p className="mt-2 truncate text-sm text-fg-muted">
                  {IMPORT_TEXT.columns.samples} {shown.join(' · ')}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
