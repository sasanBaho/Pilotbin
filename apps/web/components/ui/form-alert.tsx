import type { Ref } from 'react';

type Tone = 'error' | 'success' | 'warning' | 'info';

const TONES: Record<Tone, string> = {
  error: 'bg-danger-bg text-danger-fg',
  success: 'bg-success-bg text-success-fg',
  warning: 'bg-warning-bg text-warning-fg',
  info: 'bg-info-bg text-info-fg',
};

/**
 * Form-level message, announced by screen readers when it appears: errors and warnings as
 * alerts, success and info as status. Status colours are semantic, never the brand colour.
 */
export function FormAlert({
  tone,
  title,
  children,
  ref,
}: {
  tone: Tone;
  title?: string;
  children: string;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
      className={`rounded-control border-l-4 border-current px-4 py-3 text-base ${TONES[tone]}`}
    >
      {title ? <strong className="block font-semibold">{title}</strong> : null}
      {children}
    </div>
  );
}
