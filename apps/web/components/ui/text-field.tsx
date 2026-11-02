import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';

/** What every labelled field takes besides its own control's attributes. */
export interface FieldLabelProps {
  label: string;
  /**
   * A required field (D-119): a red asterisk after the label, "required" for screen readers,
   * and aria-required on the control. Optional fields say nothing.
   */
  requiredMark?: boolean;
  /** Beside the label, at its end: the item form's "Remove …" button (D-119). */
  labelAside?: ReactNode;
  /** `hero`: on the dark item card (D-130): light label, a large white field, errors in a light box. */
  tone?: 'surface' | 'hero';
}

/**
 * A field's label row. The asterisk is the error-red token (4.5:1 on the surfaces, checked by
 * theme-contrast.test.ts) and decorative. It and the hidden word "required" sit beside the label,
 * not in it, so the field's name stays its label and aria-required says "required" once.
 */
export function FieldLabel({
  id,
  label,
  hideLabel = false,
  requiredMark = false,
  labelAside,
  tone = 'surface',
}: FieldLabelProps & { id: string; hideLabel?: boolean }) {
  const text = (
    <label
      htmlFor={id}
      className={
        hideLabel
          ? 'sr-only'
          : tone === 'hero'
            ? 'text-sm font-bold text-on-hero-muted'
            : 'text-sm font-semibold text-fg'
      }
    >
      {label}
    </label>
  );
  if (!requiredMark && labelAside === undefined) return text;
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="flex items-baseline gap-0.5">
        {text}
        {requiredMark ? (
          <>
            <span
              aria-hidden="true"
              data-required-mark=""
              className={`text-sm font-bold ${tone === 'hero' ? 'text-attention' : 'text-danger'}`}
            >
              *
            </span>
            <span className="sr-only">required</span>
          </>
        ) : null}
      </span>
      {labelAside}
    </div>
  );
}

interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement>, FieldLabelProps {
  error?: string | undefined;
  hint?: string;
  /** Keeps the label for screen readers only, where a visible column header names the field. */
  hideLabel?: boolean;
  /** A short unit shown inside the field, at its end ("each", D-130); decorative. */
  suffix?: string | undefined;
  /** A short symbol shown inside the field, at its start ("$", "CA$", D-136); decorative. */
  prefix?: string | undefined;
  /** More ids describing the field, such as a note shared by several fields (D-130). */
  describedBy?: string | undefined;
  ref?: Ref<HTMLInputElement>;
}

/** Labelled input; the hint under it (D-130), then the error, both tied with aria-describedby. */
export function TextField({
  label,
  error,
  hint,
  hideLabel = false,
  requiredMark = false,
  labelAside,
  tone = 'surface',
  suffix,
  prefix,
  describedBy: extraDescribedBy,
  ref,
  ...inputProps
}: TextFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [extraDescribedBy ?? null, hint ? hintId : null, error ? errorId : null]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <FieldLabel
        id={id}
        label={label}
        hideLabel={hideLabel}
        requiredMark={requiredMark}
        labelAside={labelAside}
        tone={tone}
      />
      {suffix === undefined && prefix === undefined ? (
        <input
          id={id}
          ref={ref}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          aria-required={requiredMark ? true : undefined}
          className={
            tone === 'hero'
              ? 'min-h-14 w-full min-w-0 rounded-control border-2 border-surface bg-surface px-4 py-3 text-xl font-extrabold tracking-tight text-fg disabled:bg-disabled-bg disabled:text-disabled-fg aria-invalid:border-danger'
              : 'min-h-12 w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg read-only:bg-surface-sunken disabled:bg-disabled-bg disabled:text-disabled-fg aria-invalid:border-2 aria-invalid:border-danger'
          }
          {...inputProps}
        />
      ) : (
        // The box is the bordered part; the input inside it has none (D-130). The focus ring is
        // the box's, the same two-tone ring as every control (globals.css); the input's own is
        // removed with `!`, since the global :focus-visible rule is unlayered and would otherwise
        // draw a second ring inside the box, over the symbol and the unit.
        <div className="flex min-h-12 w-full min-w-0 items-center rounded-control border border-control-border bg-surface has-focus-visible:shadow-[0_0_0_2px_var(--color-focus-inner)] has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-[var(--color-focus-outer)] has-aria-invalid:border-2 has-aria-invalid:border-danger">
          {prefix === undefined ? null : (
            <span aria-hidden="true" className="flex-none pl-3 text-base font-bold text-fg-muted">
              {prefix}
            </span>
          )}
          <input
            id={id}
            ref={ref}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy || undefined}
            aria-required={requiredMark ? true : undefined}
            className={`min-h-11 w-full min-w-0 bg-transparent py-3 text-lg font-bold text-fg shadow-none! outline-none! disabled:text-disabled-fg ${prefix === undefined ? 'pl-3' : 'pl-1'} ${suffix === undefined ? 'pr-3' : ''}`}
            {...inputProps}
          />
          {suffix === undefined ? null : (
            <span aria-hidden="true" className="flex-none pr-3 pl-1 text-sm text-fg-muted">
              {suffix}
            </span>
          )}
        </div>
      )}
      {hint ? (
        <p
          id={hintId}
          className={`text-sm ${tone === 'hero' ? 'text-on-hero-muted' : 'text-fg-muted'}`}
        >
          {hint}
        </p>
      ) : null}
      {error ? (
        <p
          id={errorId}
          className={`flex items-start gap-1 text-sm font-medium ${
            tone === 'hero'
              ? 'self-start rounded-tile bg-danger-bg px-2.5 py-1.5 text-danger-fg'
              : 'text-danger'
          }`}
        >
          <ErrorIcon />
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ErrorIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="currentColor"
      className="mt-0.5 size-4 flex-none"
    >
      <path
        fillRule="evenodd"
        d="M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Zm-8-5a.75.75 0 0 1 .75.75v4.5a.75.75 0 0 1-1.5 0v-4.5A.75.75 0 0 1 10 5Zm0 10a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
      />
    </svg>
  );
}
