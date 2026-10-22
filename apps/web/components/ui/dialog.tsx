'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * A modal built on the native <dialog> (showModal): the browser traps focus, makes the page
 * behind inert, and closes on Escape (reported as onCancel). Focus returns to whatever had it
 * when the dialog opened. Single column, full width on phones.
 */
export function Dialog({
  open,
  title,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  onCancel: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      opener.current = document.activeElement;
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      if (opener.current instanceof HTMLElement) opener.current.focus();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-[440px] rounded-card border border-border bg-surface p-6 text-fg shadow-lg backdrop:bg-backdrop"
    >
      {open ? (
        <div className="flex flex-col gap-4">
          <h2 id={titleId} className="text-xl font-bold text-fg">
            {title}
          </h2>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}
