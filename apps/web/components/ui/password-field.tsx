'use client';

import { Eye, EyeOff } from 'lucide-react';
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type Ref } from 'react';

import { Icon } from './icons';
import { ErrorIcon } from './text-field';

interface PasswordFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string;
  error?: string | undefined;
  hint?: string;
  autoComplete: 'current-password' | 'new-password';
  ref?: Ref<HTMLInputElement>;
}

export const PASSWORD_TOGGLE = { show: 'Show password', hide: 'Hide password' } as const;

/**
 * A labelled password field with a "Show password" button inside it (D-114): a 44 px icon button
 * that switches the field between masked and plain text, `aria-pressed` while shown, labelled
 * "Show password" or "Hide password". Masked to begin with, and masked again when its form is
 * submitted and whenever the page is hidden (another tab, the app in the background, a locked
 * phone). The choice is kept nowhere. The input stays the same element with the same name and
 * `autocomplete`, so password managers fill and save it as before.
 */
export function PasswordField({ label, error, hint, ref, ...inputProps }: PasswordFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  const [shown, setShown] = useState(false);
  const own = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const form = own.current?.form ?? null;
    const mask = () => {
      setShown(false);
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') mask();
    };
    // Capture: masked before the form's own submit handler runs.
    form?.addEventListener('submit', mask, { capture: true });
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', mask);
    return () => {
      form?.removeEventListener('submit', mask, { capture: true });
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', mask);
    };
  }, []);

  const setRefs = (element: HTMLInputElement | null) => {
    own.current = element;
    if (typeof ref === 'function') ref(element);
    else if (ref) ref.current = element;
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold text-fg">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      <div className="relative">
        <input
          id={id}
          ref={setRefs}
          type={shown ? 'text' : 'password'}
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          className="min-h-12 w-full min-w-0 rounded-control border border-control-border bg-surface p-3 pr-14 text-base text-fg disabled:bg-disabled-bg disabled:text-disabled-fg aria-invalid:border-2 aria-invalid:border-danger"
          {...inputProps}
        />
        <button
          type="button"
          aria-controls={id}
          aria-pressed={shown}
          aria-label={shown ? PASSWORD_TOGGLE.hide : PASSWORD_TOGGLE.show}
          onClick={() => {
            setShown((now) => !now);
          }}
          className="absolute top-1/2 right-0.5 grid size-11 -translate-y-1/2 place-items-center rounded-control text-fg-muted hover:bg-surface-sunken hover:text-fg"
        >
          <Icon icon={shown ? EyeOff : Eye} className="size-5" />
        </button>
      </div>
      {error ? (
        <p id={errorId} className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {error}
        </p>
      ) : null}
    </div>
  );
}
