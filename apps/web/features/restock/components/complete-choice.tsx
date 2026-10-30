'use client';

import { useId } from 'react';

import { ORDER_MESSAGES } from '../restock-messages';

const optionClass =
  'flex min-h-12 cursor-pointer items-center gap-3 rounded-control border border-border-strong bg-surface px-3 py-2 text-fg has-checked:border-2 has-checked:border-primary';

/**
 * A required pair of radio buttons with a legend: "Is the order complete?" (Yes / No), and the
 * Update dialog's "Is this the order arriving?". `value` null leaves both unselected.
 */
export function ChoicePair({
  legend,
  yes,
  no,
  value,
  error,
  onChange,
}: {
  legend: string;
  yes: string;
  no: string;
  value: boolean | null;
  error?: string | null;
  onChange: (value: boolean) => void;
}) {
  const id = useId();
  return (
    <fieldset
      className="flex flex-col gap-2"
      aria-describedby={error === null || error === undefined ? undefined : `${id}-error`}
    >
      <legend className="mb-1 text-sm font-semibold text-fg">{legend}</legend>
      {[
        { answer: false, label: no },
        { answer: true, label: yes },
      ].map(({ answer, label }) => (
        <label key={label} className={optionClass}>
          <input
            type="radio"
            name={id}
            required
            checked={value === answer}
            className="size-5 flex-none accent-primary"
            onChange={() => {
              onChange(answer);
            }}
          />
          {label}
        </label>
      ))}
      {error === null || error === undefined ? null : (
        <p id={`${id}-error`} className="text-sm font-semibold text-danger-fg">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/**
 * "Is the order complete?" (D-125 §10): Yes, everything has arrived / No, more is coming. On the
 * 20th delivery only Yes, with why.
 */
export function CompleteChoice({
  last,
  value,
  onChange,
}: {
  last: boolean;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  if (last) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold text-fg">{ORDER_MESSAGES.complete}</p>
        <p className="text-fg">{ORDER_MESSAGES.completeYes}</p>
        <p className="text-sm text-fg-muted">{ORDER_MESSAGES.lastReceipt}</p>
      </div>
    );
  }
  return (
    <ChoicePair
      legend={ORDER_MESSAGES.complete}
      yes={ORDER_MESSAGES.completeYes}
      no={ORDER_MESSAGES.completeNo}
      value={value}
      onChange={onChange}
    />
  );
}
