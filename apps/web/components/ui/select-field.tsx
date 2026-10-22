import { useId, type Ref, type SelectHTMLAttributes } from 'react';

import { ErrorIcon } from './text-field';

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  error?: string | undefined;
  hint?: string;
  /** Keeps the label for screen readers only, where a visible column header names the field. */
  hideLabel?: boolean;
  ref?: Ref<HTMLSelectElement>;
}

/** Labelled native <select>, styled like TextField; hint and error tied with aria-describedby. */
export function SelectField({
  label,
  error,
  hint,
  hideLabel = false,
  ref,
  children,
  ...selectProps
}: SelectFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-semibold text-fg'}>
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      <select
        id={id}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className="min-h-12 w-full rounded-control border border-control-border bg-surface p-3 text-base text-fg disabled:bg-disabled-bg disabled:text-disabled-fg aria-invalid:border-2 aria-invalid:border-danger"
        {...selectProps}
      >
        {children}
      </select>
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {error}
        </p>
      ) : null}
    </div>
  );
}
