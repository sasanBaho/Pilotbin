'use client';

import { X } from 'lucide-react';
import type { RefObject } from 'react';

import { Icon } from '../../../components/ui/icons';
import { MenuButton } from '../../../components/ui/menu-button';

/** The small × beside a removable field's label on Add item (D-119): a 44 px target. */
export function RemoveFieldButton({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${label}`}
      onClick={onRemove}
      className="-my-3 -mr-2 grid size-11 flex-none place-items-center rounded-control text-fg-muted hover:bg-surface-sunken hover:text-fg"
    >
      <Icon icon={X} className="size-5" />
    </button>
  );
}

/**
 * "Add field" on Add item (D-119): a menu of the fields this person removed; choosing one puts it
 * back (and remembers that). Shown only while something is removed.
 */
export function AddFieldMenu({
  fields,
  buttonRef,
  onRestore,
}: {
  fields: ReadonlyArray<{ key: string; label: string }>;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onRestore: (key: string) => void;
}) {
  if (fields.length === 0) return null;
  return (
    <MenuButton
      label="Add field"
      text="Add field"
      align="start"
      className="relative self-start"
      buttonRef={buttonRef}
      actions={fields.map(({ key, label }) => ({
        label,
        onSelect: () => {
          onRestore(key);
        },
      }))}
    />
  );
}
