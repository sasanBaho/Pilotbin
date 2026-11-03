import { useId } from 'react';

/**
 * An on/off setting: a native checkbox with role="switch" (announced as a switch, toggled with
 * Space), drawn as a track and knob. The knob's position, not only its colour, shows the state.
 * The real input is visually hidden, so the track draws the same two-tone focus ring.
 */
export function Switch({
  label,
  description,
  checked,
  disabled,
  onChange,
  placement = 'start',
}: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  /** Where the track sits: before the words, or at the row's end (settings rows, D-158). */
  placement?: 'start' | 'end';
}) {
  const id = useId();
  const labelId = `${id}-label`;
  const descriptionId = `${id}-description`;
  return (
    <label
      className={`group flex min-h-12 items-start gap-3 ${placement === 'end' ? 'flex-row-reverse justify-between sm:items-center sm:gap-5' : ''} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
    >
      <input
        type="checkbox"
        role="switch"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      <span
        aria-hidden="true"
        className="relative mt-0.5 inline-flex h-7 w-12 flex-none items-center rounded-full border-2 border-control-border bg-surface-sunken transition-[background-color,border-color] peer-checked:border-primary peer-checked:bg-primary peer-focus-visible:shadow-[0_0_0_2px_var(--color-focus-inner)] peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--color-focus-outer)] peer-disabled:border-disabled-bg peer-disabled:bg-disabled-bg"
      >
        <span className="ml-0.5 size-5 rounded-full bg-control-border group-has-checked:translate-x-5 group-has-checked:bg-on-primary group-has-disabled:bg-disabled-fg" />
      </span>
      <span className={`flex flex-col ${placement === 'end' ? 'min-w-0 flex-1 gap-0.5' : ''}`}>
        <span
          id={labelId}
          className={placement === 'end' ? 'font-bold text-fg' : 'font-semibold text-fg'}
        >
          {label}
        </span>
        {description ? (
          <span id={descriptionId} className="text-sm text-fg-muted">
            {description}
          </span>
        ) : null}
      </span>
    </label>
  );
}
