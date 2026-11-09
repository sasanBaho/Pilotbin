'use client';

import {
  EXPORT_DEFAULT_PERIOD,
  EXPORT_HISTORY_CHOICES,
  EXPORT_PERIOD_LABELS,
  type CompanyId,
  type ExportHistoryPeriod,
} from '@pilotbin/shared';
import { useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { SelectField } from '../../../components/ui/select-field';
import { newRequestId } from '../../../lib/ids';
import { exportData } from '../api/exports-client';
import { EXPORT_TEXT, exportMessage } from '../export-text';
import { saveExport } from '../save-export';

const PERIODS = EXPORT_HISTORY_CHOICES.filter(
  (choice): choice is ExportHistoryPeriod => choice !== 'none',
);

/**
 * "Export to Excel" (D-173): current items, or current items and the stock history of a period
 * (a second sheet), and whether archived items are in. The file is built by the server and saved
 * by the browser under the server's name; `onSaved` tells the page. One requestId per press.
 * Closing while it is being built is not offered: the button waits, and says so.
 */
export function ExportDialog({
  companyId,
  open,
  onClose,
  onSaved,
}: {
  companyId: CompanyId;
  open: boolean;
  onClose: () => void;
  onSaved: (fileName: string) => void;
}) {
  const name = useId();
  const [withHistory, setWithHistory] = useState(false);
  const [period, setPeriod] = useState<ExportHistoryPeriod>(EXPORT_DEFAULT_PERIOD);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const close = () => {
    if (inFlight.current) return;
    setError(null);
    onClose();
  };
  const start = () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    exportData(
      companyId,
      { history: withHistory ? period : 'none', includeArchived },
      newRequestId(),
    ).then(
      (result) => {
        inFlight.current = false;
        setBusy(false);
        saveExport(result.contentBase64, result.fileName);
        onSaved(result.fileName);
      },
      (failure: unknown) => {
        inFlight.current = false;
        setBusy(false);
        setError(exportMessage(failure));
      },
    );
  };

  const choice = (value: boolean, label: string) => (
    <label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-control border border-border px-3 py-3 has-checked:border-2 has-checked:border-primary has-checked:bg-surface-sunken">
      <input
        type="radio"
        name={name}
        checked={withHistory === value}
        disabled={busy}
        onChange={() => {
          setWithHistory(value);
        }}
        className="mt-1 size-5 flex-none accent-primary"
      />
      <span className="font-semibold text-fg">{label}</span>
    </label>
  );

  return (
    <Dialog open={open} title={EXPORT_TEXT.title} onCancel={close} placement="sheet">
      <div className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 font-bold text-fg">{EXPORT_TEXT.legend}</legend>
          {choice(false, EXPORT_TEXT.itemsOnly)}
          {choice(true, EXPORT_TEXT.withHistory)}
        </fieldset>
        {withHistory ? (
          <div className="flex flex-col gap-2">
            <SelectField
              label={EXPORT_TEXT.period}
              value={period}
              disabled={busy}
              onChange={(event) => {
                setPeriod(event.target.value as ExportHistoryPeriod);
              }}
            >
              {PERIODS.map((key) => (
                <option key={key} value={key}>
                  {EXPORT_PERIOD_LABELS[key]}
                </option>
              ))}
            </SelectField>
            <p className="text-sm text-fg-muted">{EXPORT_TEXT.historyNote}</p>
          </div>
        ) : null}
        <label className="flex min-h-11 items-start gap-3 text-base text-fg">
          <input
            type="checkbox"
            className="mt-0.5 size-5 flex-none accent-primary"
            checked={includeArchived}
            disabled={busy}
            onChange={(event) => {
              setIncludeArchived(event.target.checked);
            }}
          />
          <span>{EXPORT_TEXT.archived}</span>
        </label>
        <p className="text-fg-muted">{EXPORT_TEXT.costs}</p>
        {busy ? (
          <p role="status" className="text-fg">
            {EXPORT_TEXT.busy}
          </p>
        ) : null}
        {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="sm:w-auto" onClick={close} disabled={busy}>
            {EXPORT_TEXT.cancel}
          </Button>
          <Button variant="primary" className="sm:w-auto" busy={busy} onClick={start}>
            {EXPORT_TEXT.confirm}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
