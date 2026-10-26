'use client';

import type { CompanyId, CorrectMovementResult, StockMovementDoc } from '@pilotbin/shared';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { ErrorIcon } from '../../../components/ui/text-field';
import { formatDateTime } from '../../../lib/format/dates';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { correctMovement } from '../api/items-client';
import {
  amountError,
  correctionChange,
  correctionLine,
  correctMessage,
  intendedDelta,
  noteError,
  recorded,
  type Direction,
} from '../correct-movement';
import { describeMovement, stockLine } from '../history/describe-movement';
import { parseAmount, NOTE_HINT, NOTE_MAX, noteCounter } from '../stock-adjust';

export interface CorrectTarget {
  id: string;
  at: number;
  movement: StockMovementDoc;
}

/**
 * "Correct a change" (D-091), opened from a movement in a manager's History: what the change
 * should have been, and why (required). The result goes back to the page (no read).
 */
export function CorrectDialog({
  companyId,
  target,
  item,
  timeZone,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: CorrectTarget | null;
  item: { name: string; unit: string; precision: number; quantity: number };
  timeZone: string | null;
  onClose: () => void;
  onDone: (result: CorrectMovementResult, target: CorrectTarget, note: string) => void;
  onEntitlementChange: () => void;
}) {
  return (
    <Dialog open={target !== null} title="Correct a change" placement="sheet" onCancel={onClose}>
      {target !== null ? (
        <CorrectForm
          key={target.id}
          companyId={companyId}
          target={target}
          item={item}
          timeZone={timeZone}
          onClose={onClose}
          onDone={onDone}
          onEntitlementChange={onEntitlementChange}
        />
      ) : null}
    </Dialog>
  );
}

const fieldClass =
  'min-h-12 w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger';

function CorrectForm({
  companyId,
  target,
  item,
  timeZone,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: CorrectTarget;
  item: { name: string; unit: string; precision: number; quantity: number };
  timeZone: string | null;
  onClose: () => void;
  onDone: (result: CorrectMovementResult, target: CorrectTarget, note: string) => void;
  onEntitlementChange: () => void;
}) {
  const m = target.movement;
  const isStart = m.source.type === 'initial';
  const start = recorded(m);
  const [direction, setDirection] = useState<Direction>(start.direction);
  const [text, setText] = useState(String(isStart ? m.newQuantity : start.amount));
  const [note, setNote] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => newRequestId());
  const saving = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);

  const amountProblem = amountError(text, item.precision);
  const amount = amountProblem === undefined ? (parseAmount(text) ?? 0) : null;
  const intended = amount === null ? null : intendedDelta(m, direction, amount);
  const change = intended === null ? null : correctionChange(m, intended, item.precision);
  const noteProblem = noteError(note);
  const original = describeMovement(m);

  async function save() {
    if (saving.current) return;
    if (amountProblem !== undefined || noteProblem !== undefined || change === 0) {
      setShowErrors(true);
      return;
    }
    if (intended === null) return;
    saving.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await correctMovement(companyId, target.id, requestId, intended, note);
      onDone(result, target, note.trim());
    } catch (caught) {
      if (changesEntitlement(caught)) onEntitlementChange();
      setFailure(correctMessage(caught, item.name));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="rounded-control border border-border p-3">
        <p className="break-words text-fg">
          <strong className="font-semibold">{original.actor} </strong>
          {original.text}
        </p>
        <p className="text-sm font-semibold text-fg tabular-nums">{stockLine(m)}</p>
        <p className="text-sm text-fg-muted">{formatDateTime(target.at, timeZone)}</p>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold text-fg">
          {isStart ? 'The starting quantity should have been' : 'It should have been'}
        </legend>
        <div className="flex items-stretch gap-2">
          {isStart ? null : (
            <select
              aria-label="Used or added"
              value={direction}
              className="min-h-12 w-28 shrink-0 rounded-control border border-control-border bg-surface px-3 text-base text-fg"
              onChange={(event) => {
                setDirection(event.target.value as Direction);
              }}
            >
              <option value="used">Used</option>
              <option value="added">Added</option>
            </select>
          )}
          <div className="flex min-w-0 flex-1 items-center rounded-control border border-control-border bg-surface has-aria-invalid:border-2 has-aria-invalid:border-danger">
            <input
              id={id}
              aria-label="Amount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={text}
              aria-invalid={showErrors && amountProblem !== undefined ? true : undefined}
              aria-describedby={`${id}-line`}
              className="min-h-12 w-full min-w-0 rounded-control bg-transparent p-3 text-lg text-fg"
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            <span className="pr-3 text-fg-muted" aria-hidden="true">
              {item.unit}
            </span>
          </div>
        </div>
        {showErrors && amountProblem !== undefined ? (
          <p className="flex items-start gap-1 text-sm font-medium text-danger">
            <ErrorIcon />
            {amountProblem}
          </p>
        ) : null}
      </fieldset>
      <p
        id={`${id}-line`}
        className={`text-lg font-semibold ${showErrors && change === 0 ? 'text-danger' : 'text-fg'}`}
      >
        {change === null ? ' ' : correctionLine(change, item.quantity, item.precision, item.unit)}
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-note`} className="text-sm font-semibold text-fg">
          Why (required)
        </label>
        <input
          id={`${id}-note`}
          type="text"
          maxLength={NOTE_MAX}
          autoComplete="off"
          value={note}
          aria-invalid={showErrors && noteProblem !== undefined ? true : undefined}
          aria-describedby={`${id}-note-hint ${id}-note-count${showErrors && noteProblem !== undefined ? ` ${id}-note-error` : ''}`}
          className={fieldClass}
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
        {showErrors && noteProblem !== undefined ? (
          <p
            id={`${id}-note-error`}
            className="flex items-start gap-1 text-sm font-medium text-danger"
          >
            <ErrorIcon />
            {noteProblem}
          </p>
        ) : null}
        <div className="flex items-start justify-between gap-3 text-sm text-fg-muted">
          <p id={`${id}-note-hint`}>{NOTE_HINT}</p>
          <p id={`${id}-note-count`} className="shrink-0">
            {noteCounter(note)}
          </p>
        </div>
      </div>
      {failure !== null ? (
        <FormAlert ref={alertRef} tone="error">
          {failure}
        </FormAlert>
      ) : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" className="sm:w-auto" busy={busy}>
          {busy ? 'Saving…' : 'Save correction'}
        </Button>
      </div>
    </form>
  );
}
