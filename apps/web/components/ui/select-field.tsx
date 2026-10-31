import { useId, type Ref, type SelectHTMLAttributes } from 'react';

import { ErrorIcon, FieldLabel, type FieldLabelProps } from './text-field';

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement>, FieldLabelProps {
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
  requiredMark = false,
  labelAside,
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
      <FieldLabel
        id={id}
        label={label}
        hideLabel={hideLabel}
        requiredMark={requiredMark}
        labelAside={labelAside}
      />
      <select
        id={id}
        ref={ref}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        aria-required={requiredMark ? true : undefined}
        className="min-h-12 w-full rounded-control border border-control-border bg-surface p-3 text-base text-fg disabled:bg-disabled-bg disabled:text-disabled-fg aria-invalid:border-2 aria-invalid:border-danger"
        {...selectProps}
      >
        {children}
      </select>
      {hint ? (
        <p id={hintId} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {error}
        </p>
      ) : null}
    </div>
  );
}
