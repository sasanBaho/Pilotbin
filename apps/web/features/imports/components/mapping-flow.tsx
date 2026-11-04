'use client';

import {
  columnNames,
  headerSignature,
  IMPORT_MAX_COLUMNS,
  IMPORT_PREVIEW_SHEETS,
  type CompanyId,
  type FieldWithId,
  type ImportJobDoc,
} from '@pilotbin/shared';
import { useEffect, useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { Spinner } from '../../../components/ui/spinner';
import { newRequestId } from '../../../lib/ids';
import { runPreview } from '../api/imports-client';
import {
  configOf,
  decimalAskOf,
  draftFromConfig,
  headerCellsOf,
  loadDraft,
  previewBlocker,
  rememberDecimalAnswer,
  sampleSeparatorOf,
  saveDraft,
  setTarget,
  startDraft,
  type ImportDraft,
} from '../import-draft';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';
import { useMappingData } from '../queries/use-mapping-data';
import { ColumnsStep } from './columns-step';
import { OptionsStep } from './options-step';
import { SavedMappings } from './saved-mappings';
import { SheetStep } from './sheet-step';
import { StepButtons, type Sub } from './step-buttons';
import { StepFrame } from './step-frame';

/**
 * Sheet, Columns and Options (D-159 §5.2–§5.4), one job's choices before a preview. The draft
 * starts from the job's last config (Back from Preview), else what this tab kept, else the
 * suggestions for the first sheet; a new sheet or heading row suggests again and keeps the
 * options. Run preview sends it all; the job's status then moves the page on.
 */
export function MappingFlow({
  companyId,
  jobId,
  job,
  fields,
  checking,
  canWrite,
  readOnlyNotice,
  onCancel,
  onBackToPreview,
}: {
  companyId: CompanyId;
  jobId: string;
  job: ImportJobDoc;
  fields: readonly FieldWithId[];
  checking: boolean;
  canWrite: boolean;
  readOnlyNotice: string;
  onCancel: () => void;
  onBackToPreview: (() => void) | null;
}) {
  const sheets = job.sheets ?? [];
  const [draft, setDraft] = useState<ImportDraft | null>(null);
  const [remap, setRemap] = useState<{ sheetName: string; headerRow: number } | null>(null);
  const [sub, setSub] = useState<Sub>(
    job.config !== undefined ? 'options' : sheets.length > 1 ? 'sheet' : 'columns',
  );
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const sheetName =
    remap?.sheetName ?? draft?.sheetName ?? job.config?.sheetName ?? sheets[0]?.name;
  const index = sheets.findIndex((s) => s.name === sheetName);
  const sheet = index < 0 ? undefined : sheets[index];
  const storedIndex =
    index >= 0 && index < IMPORT_PREVIEW_SHEETS && sheet?.previewed === true ? index : null;
  const data = useMappingData(companyId, jobId, storedIndex);
  const rows = storedIndex === null ? [] : data.rowsOf(storedIndex);

  // Start (or start again) once the sheet's rows and the saved mappings are in.
  useEffect(() => {
    if (rows === null || data.saved === null || sheet === undefined) return;
    if (draft !== null && remap === null) return;
    const headerRow = remap?.headerRow ?? sheet.headerRow ?? 1;
    const fresh = () =>
      startDraft({
        sheetName: sheet.name,
        headerRow,
        headerCells: headerCellsOf(rows, headerRow, sheet.columns ?? IMPORT_MAX_COLUMNS),
        fields,
        templates: data.saved?.map((s) => ({ id: s.id, ...s.template })) ?? [],
      });
    if (draft === null) {
      // Once a preview has run, its config is the source (D-159 §4); before, this tab's draft.
      setDraft(
        job.config === undefined ? (loadDraft(jobId) ?? fresh()) : draftFromConfig(job.config),
      );
    } else {
      setDraft({ ...fresh(), options: draft.options });
    }
    setRemap(null);
  }, [rows, data.saved, sheet, draft, remap, fields, jobId, job.config]);

  useEffect(() => {
    if (draft !== null) saveDraft(jobId, draft);
  }, [draft, jobId]);

  if (draft === null || rows === null || sheet === undefined || remap !== null) {
    return (
      <StepFrame step={sub} heading={IMPORT_TEXT.headings[sub]} fileName={job.file.name}>
        <p role="status" className="flex items-center gap-2 text-fg-muted">
          <Spinner /> Loading…
        </p>
      </StepFrame>
    );
  }

  const headerCells = headerCellsOf(rows, draft.headerRow, sheet.columns ?? IMPORT_MAX_COLUMNS);
  const ask =
    job.summary?.decimalAsk ??
    decimalAskOf(rows, draft.headerRow, draft.mapping, fields, draft.options.quantityMode);
  const blocker = previewBlocker(draft, ask);

  const run = () => {
    setRunning(true);
    setError(null);
    // The answer, if the question was asked: Import needs one given in this visit (§5.5).
    if (ask !== null && draft.decimalAnswer !== undefined) {
      rememberDecimalAnswer(jobId, draft.decimalAnswer);
    }
    runPreview(
      companyId,
      jobId,
      newRequestId(),
      configOf(draft, sampleSeparatorOf(rows, draft.headerRow)),
    )
      .catch((failure: unknown) => {
        setError(importMessage(failure));
      })
      .finally(() => {
        setRunning(false);
      });
  };

  return (
    <StepFrame
      step={sub}
      heading={IMPORT_TEXT.headings[sub]}
      fileName={job.file.name}
      onCancel={onCancel}
      cancelOffReason={canWrite ? null : readOnlyNotice}
    >
      {!canWrite ? <FormAlert tone="warning">{readOnlyNotice}</FormAlert> : null}
      {sub === 'sheet' ? (
        <SheetStep
          sheets={sheets}
          sheetName={draft.sheetName}
          headerRow={draft.headerRow}
          rows={rows}
          onSheet={(name) => {
            const next = sheets.find((s) => s.name === name);
            setRemap({ sheetName: name, headerRow: next?.headerRow ?? 1 });
          }}
          onHeaderRow={(headerRow) => {
            setRemap({ sheetName: draft.sheetName, headerRow });
          }}
        />
      ) : sub === 'columns' ? (
        <>
          <SavedMappings
            companyId={companyId}
            saved={data.saved ?? []}
            appliedId={draft.templateId}
            mapping={draft.mapping}
            headerSignature={headerSignature(headerCells)}
            matchKey={draft.options.matchKey}
            canWrite={canWrite}
            onApply={(chosen) => {
              const width = headerCells.length;
              const mapping = Object.fromEntries(
                Object.entries(chosen.template.mapping).filter(([, column]) => column < width),
              );
              setDraft({ ...draft, mapping, suggested: [], templateId: chosen.id });
            }}
            onChanged={data.reloadSaved}
          />
          <ColumnsStep
            draft={draft}
            columnNames={columnNames(headerCells)}
            rows={rows}
            fields={fields}
            onTarget={(target, column) => {
              setDraft(setTarget(draft, target, column));
            }}
          />
        </>
      ) : (
        <OptionsStep draft={draft} ask={ask} onDraft={setDraft} />
      )}
      {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
      {checking ? (
        <p role="status" className="flex items-center gap-2 font-semibold text-fg">
          <Spinner /> {IMPORT_TEXT.options.checking}
        </p>
      ) : null}
      <StepButtons
        sub={sub}
        blocker={canWrite ? blocker : readOnlyNotice}
        busy={running || checking}
        onBackToPreview={onBackToPreview}
        onMove={setSub}
        onRun={run}
      />
    </StepFrame>
  );
}
