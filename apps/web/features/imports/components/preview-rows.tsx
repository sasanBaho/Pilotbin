'use client';

import {
  rowProblemText,
  type CompanyId,
  type Currency,
  type FieldWithId,
  type ImportMapping,
  type ImportRowOutcome,
  type ImportRowsDoc,
  type RowProblem,
} from '@pilotbin/shared';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { getDb } from '../../../lib/firebase/client';
import { IMPORT_TEXT } from '../import-text';
import { changeLine, rowLabel } from '../preview-lines';
import { fetchRowsPage } from '../queries/import-reads';

type Pages =
  | { state: 'loading'; docs: ImportRowsDoc[] }
  | { state: 'error'; docs: ImportRowsDoc[] }
  | { state: 'ready'; docs: ImportRowsDoc[] };

/**
 * One outcome's rows on the Preview step (D-159 §5.5): a row document is a page of 50, read by its
 * fixed ID (one read each), with Show next 50 while more exist. Each row: its label, then its diff
 * lines or its problems in words; text only, never markup.
 */
export function PreviewRows({
  companyId,
  jobId,
  outcome,
  pageCount,
  mapping,
  fields,
  currency,
}: {
  companyId: CompanyId;
  jobId: string;
  outcome: ImportRowOutcome;
  pageCount: number;
  mapping: ImportMapping;
  fields: readonly FieldWithId[];
  currency: Currency;
}) {
  const [pages, setPages] = useState<Pages>({ state: 'loading', docs: [] });

  const load = useCallback(
    (docs: ImportRowsDoc[]) => {
      setPages({ state: 'loading', docs });
      fetchRowsPage(getDb(), companyId, jobId, outcome, docs.length).then(
        (doc) => {
          setPages({ state: 'ready', docs: doc === null ? docs : [...docs, doc] });
        },
        () => {
          setPages({ state: 'error', docs });
        },
      );
    },
    [companyId, jobId, outcome],
  );
  useEffect(() => {
    if (pageCount > 0) load([]);
    else setPages({ state: 'ready', docs: [] });
  }, [load, pageCount]);

  const rows = pages.docs.flatMap((doc) => doc.rows);
  const isNew = outcome === 'new';
  return (
    <div className="flex flex-col gap-3">
      {rows.length === 0 && pages.state === 'ready' ? (
        <p className="rounded-card border border-border bg-surface p-5 text-fg-muted">
          {IMPORT_TEXT.preview.noRows}
        </p>
      ) : rows.length === 0 ? null : (
        <ul className="divide-y divide-border rounded-card border border-border bg-surface">
          {rows.map((row) => (
            <li key={row.rowNo} className="flex flex-col gap-1 px-4 py-3 sm:px-5">
              <span className="font-bold text-fg">{rowLabel(row, mapping)}</span>
              {row.skipped === true ? (
                <span className="text-sm text-fg-muted">{IMPORT_TEXT.preview.skipped}</span>
              ) : null}
              {row.problems.length > 0 ? (
                <ul className="flex flex-col gap-0.5 text-sm text-danger-fg">
                  {row.problems.map((problem, i) => (
                    <li key={i}>⚠ {rowProblemText(problem as RowProblem)}</li>
                  ))}
                </ul>
              ) : (
                <ul className="flex flex-col gap-0.5 text-sm text-fg-muted">
                  {row.changes.map((change, i) => (
                    <li key={i} className="break-words">
                      {changeLine(change, { fields, currency }, isNew)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {pages.state === 'loading' ? (
        <p role="status" className="text-fg-muted">
          Loading…
        </p>
      ) : null}
      {pages.state === 'error' ? (
        <div className="flex flex-col gap-2">
          <FormAlert tone="error">{IMPORT_TEXT.preview.pageFailed}</FormAlert>
          <Button
            variant="secondary"
            className="sm:w-auto sm:self-start"
            onClick={() => {
              load(pages.docs);
            }}
          >
            {IMPORT_TEXT.tryAgain}
          </Button>
        </div>
      ) : null}
      {pages.state === 'ready' && pages.docs.length > 0 && pages.docs.length < pageCount ? (
        <Button
          variant="secondary"
          className="sm:w-auto sm:self-center"
          onClick={() => {
            load(pages.docs);
          }}
        >
          {IMPORT_TEXT.preview.showNext}
        </Button>
      ) : null}
    </div>
  );
}
