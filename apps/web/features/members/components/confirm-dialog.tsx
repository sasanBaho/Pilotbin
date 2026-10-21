'use client';

import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';

export interface ConfirmRequest {
  title: string;
  body: string;
  confirmLabel: string;
  busyLabel: string;
  run: () => Promise<void>;
}

/** Asks before an action that changes access (remove, role change, revoke, leave). */
export function ConfirmDialog({
  request,
  onClose,
}: {
  request: ConfirmRequest | null;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  async function confirm() {
    if (request === null || busy) return;
    setBusy(true);
    try {
      await request.run();
    } finally {
      setBusy(false);
      onClose();
    }
  }

  return (
    <Dialog
      open={request !== null}
      title={request?.title ?? ''}
      onCancel={() => {
        if (!busy) onClose();
      }}
    >
      <p className="text-fg">{request?.body}</p>
      <Button busy={busy} onClick={() => void confirm()}>
        {busy ? request?.busyLabel : request?.confirmLabel}
      </Button>
      <Button variant="secondary" disabled={busy} onClick={onClose}>
        Cancel
      </Button>
    </Dialog>
  );
}
