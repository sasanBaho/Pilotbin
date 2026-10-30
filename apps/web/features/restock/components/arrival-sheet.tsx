'use client';

import { MAX_ARRIVAL_CHANGES, type CompanyId } from '@pilotbin/shared';
import { useEffect, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { changesEntitlement } from '../../members/member-errors';
import { restockApi } from '../api/restock-client';
import { MANAGERS_ONLY, ORDER_MESSAGES, restockErrorText } from '../restock-messages';
import { ArrivalFields, arrivalError } from './arrival-fields';

/** The order whose date changes, as it is now. */
export interface ArrivalTarget {
  purchaseRequestId: string;
  name: string;
  date: string;
  time: string | undefined;
  /** Changes so far (at most 10, D-125). */
  changes: number;
}

/**
 * Change arrival date (FR-PUR-02), managers only: prefilled with the estimate as it is; at most
 * 10 changes per order, so it says how many are left. The same date and time again changes
 * nothing and doesn't count. One requestId per opened sheet.
 */
export function ArrivalSheet({
  companyId,
  target,
  timeZone,
  onClose,
  onDone,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  target: ArrivalTarget | null;
  timeZone: string | null;
  onClose: () => void;
  onDone: (text: string) => void;
  onEntitlementChange: () => void;
}) {
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requestId = useRef(newRequestId());
  const inFlight = useRef(false);
  const failureRef = useRef<HTMLDivElement>(null);

  const [openedFor, setOpenedFor] = useState<ArrivalTarget | null>(null);
  if (target !== openedFor) {
    setOpenedFor(target);
    if (target !== null) {
      setDate(target.date);
      setTime(target.time ?? '');
      setDateError(null);
      setFailure(null);
    }
  }
  useEffect(() => {
    if (target !== null) requestId.current = newRequestId();
  }, [target]);
  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  async function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (target === null || inFlight.current) return;
    const problem = arrivalError(date, timeZone, Date.now());
    setDateError(problem);
    if (problem !== null) return;
    inFlight.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await restockApi.changeArrival(
        companyId,
        requestId.current,
        target.purchaseRequestId,
        { date, time: time === '' ? undefined : time },
      );
      onDone(result.changed ? ORDER_MESSAGES.arrivalChanged : ORDER_MESSAGES.arrivalSame);
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setFailure(restockErrorText(error, target.name, timeZone, MANAGERS_ONLY));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const left = target === null ? 0 : MAX_ARRIVAL_CHANGES - target.changes;
  return (
    <Dialog
      open={target !== null}
      title={target === null ? '' : ORDER_MESSAGES.arrivalTitle(target.name)}
      placement="sheet"
      onCancel={onClose}
    >
      <form noValidate className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
        {left <= 0 ? (
          <FormAlert tone="info">{ORDER_MESSAGES.arrivalLimit}</FormAlert>
        ) : (
          <>
            <ArrivalFields
              date={date}
              time={time}
              error={dateError}
              timeZone={timeZone}
              onDate={(value) => {
                setDate(value);
                setDateError(null);
              }}
              onTime={setTime}
            />
            <p className="text-sm text-fg-muted">{ORDER_MESSAGES.changesLeft(left)}</p>
          </>
        )}
        {failure === null ? null : (
          <FormAlert ref={failureRef} tone="error">
            {failure}
          </FormAlert>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" className="sm:w-auto" onClick={onClose}>
            Cancel
          </Button>
          {left <= 0 ? null : (
            <Button type="submit" className="sm:w-auto" busy={busy}>
              {busy ? ORDER_MESSAGES.orderSaving : ORDER_MESSAGES.changeArrival}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
