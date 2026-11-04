import {
  IMPORT_RESULT_LIST_MAX,
  rowProblemText,
  type CompanyId,
  type ImportJobResult,
  type ImportMapping,
  type ImportPreviewRow,
  type RowProblem,
} from '@pilotbin/shared';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { IMPORT_TEXT } from '../import-text';
import { rowLabel } from '../preview-lines';
import { fetchRowsPage } from '../queries/import-reads';

const R = IMPORT_TEXT.result;
type Row = ImportJobResult['notApplied'][number];

/**
 * "Row 4 · Masking tape: someone updated this item after the preview." Under its own heading, so
 * the heading's words ("Changed meanwhile") aren't repeated at the start of each line.
 */
export function notAppliedLine(row: Row): string {
  const label =
    row.label === undefined
      ? `Row ${String(row.rowNo)}`
      : `Row ${String(row.rowNo)} · ${row.label}`;
  if (row.problem === undefined) {
    return `${label}: ${row.status === 'conflict' ? R.changedWord : R.notImportedWord}`;
  }
  const text = rowProblemText(row.problem as RowProblem).replace(/^Changed meanwhile: /, '');
  return `${label}: ${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** "Row 5 · Brush 2": Also in row 6. …": a preview problem row and its first problem. */
function previewProblemLine(row: ImportPreviewRow, mapping: ImportMapping): string {
  const first = row.problems[0];
  return first === undefined
    ? `${rowLabel(row, mapping)}: ${R.notImportedWord}`
    : `${rowLabel(row, mapping)}: ${rowProblemText(first as RowProblem)}`;
}

type PreviewRows =
  { state: 'loading' } | { state: 'failed' } | { state: 'ready'; rows: ImportPreviewRow[] };

/**
 * The preview's problem rows, for the Not imported box (the 6b review: say which rows and why).
 * They are still in their row document: the first one holds up to 50, one read.
 */
function usePreviewProblemRows(companyId: CompanyId, jobId: string, wanted: number): PreviewRows {
  const [rows, setRows] = useState<PreviewRows>({ state: 'loading' });
  useEffect(() => {
    if (wanted === 0) {
      setRows({ state: 'ready', rows: [] });
      return undefined;
    }
    let live = true;
    fetchRowsPage(getDb(), companyId, jobId, 'problem', 0).then(
      (doc) => {
        if (!live) return;
        setRows({ state: 'ready', rows: (doc?.rows ?? []).slice(0, wanted) });
      },
      () => {
        if (live) setRows({ state: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, jobId, wanted]);
  return rows;
}

/**
 * The rows that didn't apply, in two parts whose counts are the tiles' (the owner's 6b review):
 * **Changed meanwhile**, left as they were and counted apart; **Not imported**, the rows refused
 * at the commit, then the preview's problem rows, up to 20 in all with their reasons. The problem
 * report below has every one.
 */
export function ResultRows({
  companyId,
  jobId,
  mapping,
  result,
  previewProblems,
}: {
  companyId: CompanyId;
  jobId: string;
  mapping: ImportMapping;
  result: ImportJobResult;
  previewProblems: number;
}) {
  const conflicts = result.notApplied.filter((row) => row.status === 'conflict');
  const failed = result.notApplied.filter((row) => row.status === 'failed');
  const room = Math.max(0, IMPORT_RESULT_LIST_MAX - failed.length);
  const preview = usePreviewProblemRows(companyId, jobId, Math.min(room, previewProblems));
  const previewLines =
    preview.state === 'ready' ? preview.rows.map((row) => previewProblemLine(row, mapping)) : [];
  const moreChanged = Math.max(0, result.changedMeanwhile - conflicts.length);
  const shownPreview = previewLines.length;
  const moreNotImported = Math.max(0, result.notImported - failed.length - shownPreview);
  return (
    <>
      {result.changedMeanwhile > 0 ? (
        <section className="flex flex-col gap-2 rounded-card border border-border bg-surface p-5">
          <h2 className="font-bold text-fg">{R.changedTitle(result.changedMeanwhile)}</h2>
          <p className="text-sm text-fg-muted">{R.changedIntro}</p>
          <Lines lines={conflicts.map(notAppliedLine)} />
          {moreChanged > 0 ? <p className="text-sm text-fg-muted">{R.more(moreChanged)}</p> : null}
        </section>
      ) : null}
      {result.notImported > 0 ? (
        <section className="flex flex-col gap-2 rounded-card border border-border bg-surface p-5">
          <h2 className="font-bold text-fg">{R.notImportedTitle(result.notImported)}</h2>
          <Lines lines={[...failed.map(notAppliedLine), ...previewLines]} />
          {preview.state === 'loading' && previewProblems > 0 ? (
            <p role="status" className="text-sm text-fg-muted">
              Loading…
            </p>
          ) : preview.state === 'failed' ? (
            <p className="text-sm text-fg-muted">{R.seeReport}</p>
          ) : moreNotImported > 0 ? (
            <p className="text-sm text-fg-muted">{R.moreBelow(moreNotImported)}</p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

function Lines({ lines }: { lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 text-fg">
      {lines.map((line, i) => (
        <li key={i} className="break-words">
          {line}
        </li>
      ))}
    </ul>
  );
}
