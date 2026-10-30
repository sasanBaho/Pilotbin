import type { ButtonHTMLAttributes, Ref } from 'react';

import { Spinner } from './spinner';

type Variant = 'primary' | 'attention' | 'add' | 'secondary' | 'link';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-primary text-on-primary hover:enabled:bg-primary-hover disabled:bg-disabled-bg disabled:text-disabled-fg',
  /** Tangerine, for the one most important action on a screen (D-127): graphite text on it. */
  attention:
    'bg-attention text-on-attention hover:enabled:bg-attention-hover disabled:bg-disabled-bg disabled:text-disabled-fg',
  /** Add and create actions (D-124's `go`): tangerine since D-127, graphite text on it. */
  add: 'bg-go text-on-go hover:enabled:bg-go-hover disabled:bg-disabled-bg disabled:text-disabled-fg',
  secondary:
    'border border-border-strong bg-surface text-fg hover:enabled:bg-surface-sunken disabled:border-transparent disabled:bg-disabled-bg disabled:text-disabled-fg',
  link: 'font-medium text-link underline underline-offset-2 disabled:text-disabled-fg',
};

/**
 * 48 px tall touch target (44 px is the floor; AI guide §3). Colour transitions exclude
 * outline-color, so the keyboard focus ring appears at full contrast immediately instead of
 * fading in from the text colour. Defaults to type="button" so forms
 * opt in to submit. `busy` disables the button and shows a spinner next to the (busy) label.
 */
export function Button({
  variant = 'primary',
  busy = false,
  className = '',
  type = 'button',
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type={type}
      disabled={disabled === true || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-base font-bold transition-[background-color,border-color,color] disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
      {...props}
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
}
