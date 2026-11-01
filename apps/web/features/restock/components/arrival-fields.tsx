'use client';

import { addDays, ARRIVAL_MAX_DAYS_AHEAD, arrivalDateProblem, zonedDayKey } from '@pilotbin/shared';
import { useId } from 'react';

import { arrivalProblemText, ORDER_MESSAGES } from '../restock-messages';

/** The company's zone, or this device's while the company's isn't known. */
export const zoneOf = (timeZone: string | null) =>
  timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * The date's problem in words, or null when it can be sent: required, from today up to 365 days
 * ahead in the company's calendar (D-125 §6). The server checks it again.
 */
export function arrivalError(date: string, timeZone: string | null, nowMs: number): string | null {
  if (date === '') return ORDER_MESSAGES.arrivalMissing;
  return arrivalProblemText(arrivalDateProblem(date, nowMs, zoneOf(timeZone)));
}

const inputClass =
  'min-h-12 w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg aria-invalid:border-2 aria-invalid:border-danger';

/**
 * Expected arrival date (required), the browser's date input, limited to today up to a year ahead
 * in the company's calendar. A date only (D-137): no time of day.
 */
export function ArrivalFields({
  date,
  error,
  timeZone,
  onDate,
}: {
  date: string;
  error: string | null;
  timeZone: string | null;
  onDate: (value: string) => void;
}) {
  const id = useId();
  const today = zonedDayKey(Date.now(), zoneOf(timeZone));
  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={`${id}-date`} className="text-sm font-semibold text-fg">
          {ORDER_MESSAGES.arrivalDate}
        </label>
        <input
          id={`${id}-date`}
          type="date"
          required
          min={today}
          max={addDays(today, ARRIVAL_MAX_DAYS_AHEAD)}
          value={date}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={`${id}-hint${error === null ? '' : ` ${id}-error`}`}
          className={inputClass}
          onChange={(event) => {
            onDate(event.target.value);
          }}
        />
        <p id={`${id}-hint`} className="text-sm text-fg-muted">
          {ORDER_MESSAGES.arrivalHint}
        </p>
        {error === null ? null : (
          <p id={`${id}-error`} className="text-sm font-semibold text-danger-fg">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
