'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * A modal built on the native <dialog> (showModal): the browser traps focus, makes the page
 * behind inert, and closes on Escape (reported as onCancel). Focus returns to whatever had it
 * when the dialog opened. Single column, full width on phones.
 *
 * It renders into document.body (a portal), so a dialog opened from inside a form (the item
 * form's "New category" and "Other" unit, D-080) never nests a form in a form, and a submit
 * inside it stops there instead of also submitting the outer form.
 *
 * `placement="sheet"` (D-084): a bottom sheet below 640 px (full width, on the bottom edge,
 * clear of the home indicator), the same centred dialog from 640 px.
 */
/** Below sm: pinned to the bottom edge, full width, square bottom corners, safe-area padding. */
const SHEET =
  'max-sm:mx-0 max-sm:mt-auto max-sm:mb-0 max-sm:w-full max-sm:max-w-none max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0 max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]';

export function Dialog({
  open,
  title,
  onCancel,
  placement = 'center',
  size = 'normal',
  children,
}: {
  open: boolean;
  title: string;
  onCancel: () => void;
  placement?: 'center' | 'sheet';
  /** `wide`: up to 960 px, for a photo (the item page's viewer, D-099). */
  size?: 'normal' | 'wide';
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHost(document.body);
  }, []);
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
  }, [open, host]);

  if (host === null) return null;
  return createPortal(
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onSubmit={(event) => {
        // React bubbles events through portals to their owners: keep a submit in here.
        event.stopPropagation();
      }}
      className={`m-auto w-[calc(100%-2rem)] ${size === 'wide' ? 'max-w-[960px]' : 'max-w-[440px]'} rounded-card border border-border bg-surface p-6 text-fg shadow-lg backdrop:bg-backdrop ${placement === 'sheet' ? SHEET : ''}`}
    >
      {open ? (
        <div className="flex flex-col gap-4">
          <h2 id={titleId} className="text-xl font-bold text-fg">
            {title}
          </h2>
          {children}
        </div>
      ) : null}
    </dialog>,
    host,
  );
}
