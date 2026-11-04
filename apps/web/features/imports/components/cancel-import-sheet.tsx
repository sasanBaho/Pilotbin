'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { cancelImport } from '../api/imports-client';
import { importMessage } from '../import-messages';
import { IMPORT_TEXT } from '../import-text';

/**
 * "Cancel this import?" before the commit (D-159 §4): nothing has been imported yet. During a
 * commit (`stopping`: rows done and left) it is "Stop this import?": what is imported stays
 * (D-153). One request per opening, so a retry after a lost answer cancels once. `onCancelled`
 * moves the page on.
 */
export function CancelImportSheet({
  companyId,
  jobId,
  open,
  onClose,
  onCancelled,
  stopping,
}: {
  companyId: CompanyId;
  jobId: string;
  open: boolean;
  onClose: () => void;
  onCancelled: () => void;
  stopping?: { done: number; left: number } | undefined;
}) {
  const words =
    stopping === undefined
      ? IMPORT_TEXT.cancel
      : { ...IMPORT_TEXT.stop, body: IMPORT_TEXT.stop.body(stopping.done, stopping.left) };
  const requestId = useRef(newRequestId());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = () => {
    if (busy) return;
    setError(null);
    requestId.current = newRequestId();
    onClose();
  };
  const confirm = () => {
    setBusy(true);
    setError(null);
    cancelImport(companyId, jobId, requestId.current).then(
      () => {
        setBusy(false);
        onCancelled();
      },
      (failure: unknown) => {
        setBusy(false);
        setError(importMessage(failure));
      },
    );
  };

  return (
    <Dialog open={open} title={words.title} onCancel={close} placement="sheet">
      <div className="flex flex-col gap-4">
        <p className="text-fg">{words.body}</p>
        {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="sm:w-auto" onClick={close} disabled={busy}>
            {words.keep}
          </Button>
          <Button variant="primary" className="sm:w-auto" busy={busy} onClick={confirm}>
            {words.confirm}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
