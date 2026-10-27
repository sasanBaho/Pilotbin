'use client';

import {
  CONFIRM_DUE_DAYS,
  CONFIRM_MESSAGE_MAX,
  type CompanyId,
  type SendConfirmRequestInput,
} from '@pilotbin/shared';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { formatShortDate } from '../../../lib/format/dates';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { countActiveItems, sendConfirmRequest } from '../api/confirm-client';
import { CONFIRM_MESSAGES, sendErrorText, sendResultText } from '../confirm-messages';

/** What a manager asks about (D-109): a category, a location, or one item. */
export interface AskTarget {
  kind: 'category' | 'location' | 'item';
  id: string;
  name: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export const ASK_MESSAGES = {
  messageRequired: 'Write a message.',
  daysRange: `Choose ${String(CONFIRM_DUE_DAYS.min)} to ${String(CONFIRM_DUE_DAYS.max)} days.`,
  messageHint: 'Everyone in the company sees it.',
} as const;

const TITLES: Record<AskTarget['kind'], (name: string) => string> = {
  category: (name) => `Ask to confirm “${name}”`,
  location: (name) => `Ask to confirm “${name}”`,
  item: (name) => `Ask to confirm “${name}”`,
};

const SCOPE_LINE: Record<AskTarget['kind'], string> = {
  category: 'Every active item in this category, as it is now.',
  location: 'Every active item in this location, as it is now.',
  item: 'This item.',
};

function scopeOf(target: AskTarget): SendConfirmRequestInput['scope'] {
  return target.kind === 'item'
    ? { kind: 'items', itemIds: [target.id] }
    : { kind: target.kind, id: target.id };
}

/**
 * "Ask to confirm" (D-093, D-109): one sheet with the message (prefilled, 300 characters at
 * most, with a counter), the due date in days (7 by default, 1–30, with the date it lands on),
 * and Send. One request ID per opened sheet, kept across retries, so a double tap or a retry
 * after a lost answer can't send two. The result, or a refusal the manager can act on (more
 * than 200 items says how many there are), goes to `onDone`; a failure stays in the sheet.
 */
export function AskConfirmSheet({
  companyId,
  target,
  timeZone,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: AskTarget | null;
  timeZone: string | null;
  onClose: () => void;
  onDone: (text: string, tone: 'success' | 'info') => void;
  onEntitlementChange: () => void;
}) {
  const id = useId();
  const [message, setMessage] = useState<string>(CONFIRM_MESSAGES.defaultMessage);
  const [days, setDays] = useState(String(CONFIRM_DUE_DAYS.default));
  const [errors, setErrors] = useState<{ message?: string; days?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(newRequestId());
  const failureRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);

  // A new sheet: fresh fields and a fresh request ID.
  useEffect(() => {
    if (target === null) return;
    setMessage(CONFIRM_MESSAGES.defaultMessage);
    setDays(String(CONFIRM_DUE_DAYS.default));
    setErrors({});
    setFailure(null);
    requestId.current = newRequestId();
  }, [target]);

  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  const dueDays = Number(days);
  const daysValid =
    /^\d+$/.test(days.trim()) && dueDays >= CONFIRM_DUE_DAYS.min && dueDays <= CONFIRM_DUE_DAYS.max;

  async function send(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (target === null || inFlight.current) return;
    const found: { message?: string; days?: string } = {};
    if (message.trim() === '') found.message = ASK_MESSAGES.messageRequired;
    if (!daysValid) found.days = ASK_MESSAGES.daysRange;
    setErrors(found);
    if (found.message !== undefined || found.days !== undefined) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await sendConfirmRequest(
        companyId,
        requestId.current,
        scopeOf(target),
        // Everyone, as the sheet says ("Asked the team…"), until slice 3b's audience picker.
        { kind: 'everyone' },
        message,
        dueDays,
      );
      onDone(
        sendResultText(result, target.name),
        result.confirmRequestId === null ? 'info' : 'success',
      );
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      let count: number | null = null;
      if (target.kind !== 'item' && callableErrorCode(error) === 'CONFIRM_TOO_MANY_ITEMS') {
        count = await countActiveItems(companyId, target.kind, target.id).catch(() => null);
      }
      setFailure(sendErrorText(error, target.name, count));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const dueLine = daysValid
    ? `Due ${formatShortDate(Date.now() + dueDays * DAY_MS, timeZone)}.`
    : ' ';

  return (
    <Dialog
      open={target !== null}
      title={target === null ? '' : TITLES[target.kind](target.name)}
      placement="sheet"
      onCancel={onClose}
    >
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void send(event)}>
        <p className="text-fg-muted">{target === null ? '' : SCOPE_LINE[target.kind]}</p>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-message`} className="text-sm font-semibold text-fg">
            Message
          </label>
          <textarea
            id={`${id}-message`}
            rows={3}
            maxLength={CONFIRM_MESSAGE_MAX}
            value={message}
            aria-invalid={errors.message === undefined ? undefined : true}
            aria-describedby={`${id}-hint ${id}-count${errors.message === undefined ? '' : ` ${id}-message-error`}`}
            className="w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger"
            onChange={(event) => {
              setMessage(event.target.value);
            }}
          />
          <div className="flex items-start justify-between gap-3 text-sm text-fg-muted">
            <p id={`${id}-hint`}>{ASK_MESSAGES.messageHint}</p>
            <p id={`${id}-count`} className="shrink-0">
              {`${String(message.length)}/${String(CONFIRM_MESSAGE_MAX)}`}
            </p>
          </div>
          {errors.message === undefined ? null : (
            <p id={`${id}-message-error`} className="text-sm font-semibold text-danger-fg">
              {errors.message}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-days`} className="text-sm font-semibold text-fg">
            Due in (days)
          </label>
          <input
            id={`${id}-days`}
            type="number"
            inputMode="numeric"
            min={CONFIRM_DUE_DAYS.min}
            max={CONFIRM_DUE_DAYS.max}
            step={1}
            value={days}
            aria-invalid={errors.days === undefined ? undefined : true}
            aria-describedby={`${id}-due${errors.days === undefined ? '' : ` ${id}-days-error`}`}
            className="min-h-12 w-32 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger"
            onChange={(event) => {
              setDays(event.target.value);
            }}
          />
          <p id={`${id}-due`} className="text-sm text-fg-muted">
            {dueLine}
          </p>
          {errors.days === undefined ? null : (
            <p id={`${id}-days-error`} className="text-sm font-semibold text-danger-fg">
              {errors.days}
            </p>
          )}
        </div>
        {failure === null ? null : (
          <FormAlert ref={failureRef} tone="error">
            {failure}
          </FormAlert>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="sm:w-auto" busy={busy}>
            {busy ? 'Sending…' : 'Send'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
