import type { ButtonHTMLAttributes } from 'react';

type Variant = 'primary' | 'secondary' | 'link';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-blue-700 text-white hover:bg-blue-800 disabled:bg-blue-300',
  secondary:
    'border border-slate-400 bg-white text-slate-900 hover:bg-slate-50 disabled:text-slate-400',
  link: 'text-blue-700 underline hover:text-blue-900 disabled:text-slate-400',
};

/** ≥ 44 px tall touch target (AI guide §3). Defaults to type="button" so forms opt in to submit. */
export function Button({
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type={type}
      className={`min-h-11 w-full rounded-md px-4 py-2 text-base font-medium disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
      {...props}
    />
  );
}
