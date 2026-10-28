import { useId, type Ref, type TextareaHTMLAttributes } from 'react';

import { ErrorIcon, FieldLabel, type FieldLabelProps } from './text-field';

interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldLabelProps {
  error?: string | undefined;
  hint?: string;
  ref?: Ref<HTMLTextAreaElement>;
}

/** Labelled multi-line input, styled like TextField; error and hint tied by aria-describedby. */
export function TextArea({
  label,
  error,
  hint,
  requiredMark = false,
  labelAside,
  ref,
  rows = 3,
  ...props
}: TextAreaProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <FieldLabel id={id} label={label} requiredMark={requiredMark} labelAside={labelAside} />
      {hint ? (
        <p id={hintId} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      <textarea
        id={id}
        ref={ref}
        rows={rows}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        aria-required={requiredMark ? true : undefined}
        className="w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg disabled:bg-disabled-bg disabled:text-disabled-fg aria-invalid:border-2 aria-invalid:border-danger"
        {...props}
      />
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {error}
        </p>
      ) : null}
    </div>
  );
}
