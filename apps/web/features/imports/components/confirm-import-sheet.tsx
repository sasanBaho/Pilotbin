'use client';

import { REFERENCE_KINDS, type CompanyId, type ImportJobDoc } from '@pilotbin/shared';
import { useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { newRequestId } from '../../../lib/ids';
import { commitImport } from '../api/imports-client';
import { newItemsLine, quantityLine } from '../commit-progress';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';

const C = IMPORT_TEXT.confirm;
const KIND_WORDS = {
  category: ['new category', 'new categories'],
  supplier: ['new supplier', 'new suppliers'],
  location: ['new location', 'new locations'],
} as const;

/** "3 new suppliers and 1 new category": the names the import adds first, by kind. */
export function newNamesParts(summary: NonNullable<ImportJobDoc['summary']>): string[] {
  return REFERENCE_KINDS.flatMap((kind) => {
    const count = summary.newReferences[kind].length;
    if (count === 0) return [];
    const [one, many] = KIND_WORDS[kind];
    return [`${String(count)} ${count === 1 ? one : many}`];
  });
}

/**
 * The confirm sheet (D-159 §6): the plain summary, with the quantity mode in its own words, then
 * Import (`commitImport`). One request per opening, so a retry after a lost answer returns the
 * state. A preview over a day old goes back to the Preview step (`onExpired`); the job's status
 * moves the page to the progress on success.
 */
export function ConfirmImportSheet({
  companyId,
  jobId,
  job,
  open,
  onClose,
  onExpired,
}: {
  companyId: CompanyId;
  jobId: string;
  job: ImportJobDoc;
  open: boolean;
  onClose: () => void;
  onExpired: () => void;
}) {
  const requestId = useRef(newRequestId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = job.summary;
  const config = job.config;
  if (summary === undefined || config === undefined) return null;
  const names = newNamesParts(summary);
  const newStart = newItemsLine(config.quantityMode, summary.new);

  const close = () => {
    if (busy) return;
    setError(null);
    requestId.current = newRequestId();
    onClose();
  };
  const confirm = () => {
    setBusy(true);
    setError(null);
    commitImport(companyId, jobId, requestId.current).then(
      () => {
        setBusy(false);
      },
      (failure: unknown) => {
        setBusy(false);
        const code = callableErrorCode(failure);
        if (code === 'IMPORT_EXPIRED') {
          requestId.current = newRequestId();
          onExpired();
          return;
        }
        setError(code === 'PLAN_LIMIT_EXCEEDED' ? C.planReached : importMessage(failure));
      },
    );
  };

  return (
    <Dialog
      open={open}
      title={C.title(summary.new + summary.updated)}
      onCancel={close}
      placement="sheet"
    >
      <div className="flex flex-col gap-4">
        <ul className="flex list-disc flex-col gap-1 pl-5 text-fg">
          <li>{C.counts(summary.new, summary.updated)}</li>
          <li>{quantityLine(config.quantityMode, summary.quantityChanges)}</li>
          {newStart === null ? null : <li>{newStart}</li>}
          {names.length === 0 ? null : <li>{C.names(names)}</li>}
          {summary.problem === 0 ? null : <li>{C.problems(summary.problem)}</li>}
        </ul>
        {/* True as built: stock changes are movements, field changes item.imported entries. */}
        <p className="text-sm text-fg-muted">
          {C.leave} {C.history}
        </p>
        {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="sm:w-auto" onClick={close} disabled={busy}>
            {C.cancel}
          </Button>
          <Button variant="attention" className="sm:w-auto" busy={busy} onClick={confirm}>
            {busy ? C.starting : C.confirm}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
