'use client';

import { Button } from '../../../components/ui/button';
import { IMPORT_TEXT } from '../import-text';

export type Sub = 'sheet' | 'columns' | 'options';

/**
 * Back, Next and Run preview under Sheet, Columns and Options (D-159 §4). Run preview is off with
 * the reason under it (no quantity mode, the decimal question, nothing to match by, read-only).
 */
export function StepButtons({
  sub,
  blocker,
  busy,
  onBackToPreview,
  onMove,
  onRun,
}: {
  sub: Sub;
  blocker: string | null;
  busy: boolean;
  onBackToPreview: (() => void) | null;
  onMove: (sub: Sub) => void;
  onRun: () => void;
}) {
  const back: Sub | null = sub === 'options' ? 'columns' : sub === 'columns' ? 'sheet' : null;
  return (
    <div className="flex flex-col gap-2">
      {sub === 'options' && blocker !== null ? (
        <p id="run-preview-blocker" className="text-sm font-semibold text-fg-muted">
          {blocker}
        </p>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row">
          {back === null ? null : (
            <Button
              variant="secondary"
              className="sm:w-auto"
              disabled={busy}
              onClick={() => {
                onMove(back);
              }}
            >
              {IMPORT_TEXT.back}
            </Button>
          )}
          {onBackToPreview === null ? null : (
            <Button variant="link" className="sm:w-auto" disabled={busy} onClick={onBackToPreview}>
              {IMPORT_TEXT.preview.backToPreview}
            </Button>
          )}
        </div>
        {sub === 'options' ? (
          <Button
            variant="attention"
            className="sm:w-auto"
            busy={busy}
            disabled={blocker !== null}
            aria-describedby={blocker === null ? undefined : 'run-preview-blocker'}
            onClick={onRun}
          >
            {IMPORT_TEXT.options.run}
          </Button>
        ) : (
          <Button
            variant="primary"
            className="sm:w-auto"
            onClick={() => {
              onMove(sub === 'sheet' ? 'columns' : 'options');
            }}
          >
            {IMPORT_TEXT.next}
          </Button>
        )}
      </div>
    </div>
  );
}
