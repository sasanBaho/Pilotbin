'use client';

import type { CompanyId } from '@pilotbin/shared';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { useReadOnlyText } from '../../company/entitlement-context';
import { readOnlyText } from '../../company/read-only-text';

export const ADD_ITEM_MESSAGES = {
  readOnly: readOnlyText('trial', 'addingList'),
} as const;

/**
 * "Add item" (D-077, D-079; shared by Items and the dashboard, D-119), for every member. From
 * 1024 px a button in the page header; on phones a round + button above the bottom bar (the page
 * keeps room for it with pb-24). In a read-only company: the button shown off at every width, with
 * why under it (read-only is named first, D-135 §6.1). An employee whose company turned off "Add
 * items" (D-135) gets no button at all: a standing choice, not a passing state. The plan's item
 * limit is checked when the item is saved, as on Items (the form says so).
 */
export function AddItemButton({
  companyId,
  canAdd,
  allowed,
}: {
  companyId: CompanyId;
  /** The company can write (not read-only). */
  canAdd: boolean;
  /** This member may add items: managers, and employees while "Add items" is on. */
  allowed: boolean;
}) {
  const readOnly = useReadOnlyText();
  const why = useId();
  if (canAdd && !allowed) return null;
  if (!canAdd) {
    return (
      <div className="flex max-w-56 flex-col items-end gap-1 text-right">
        <button
          type="button"
          disabled
          aria-describedby={why}
          className="inline-flex min-h-12 cursor-not-allowed items-center gap-2 rounded-full bg-disabled-bg px-5 font-bold text-disabled-fg"
        >
          <Icon icon={Plus} strokeWidth={2.4} />
          Add item
        </button>
        <p id={why} className="text-sm text-fg-muted">
          {readOnly('addingList')}
        </p>
      </div>
    );
  }
  return (
    <>
      <Link
        href={companyHref(companyId, 'newItem')}
        className="hidden min-h-12 flex-none items-center gap-2 rounded-full bg-go px-5 font-bold text-on-go hover:bg-go-hover lg:inline-flex"
      >
        <Icon icon={Plus} strokeWidth={2.4} />
        Add item
      </Link>
      {/* Phones: above the bottom bar; the page keeps room (pb-24) so it never covers a row. */}
      <Link
        href={companyHref(companyId, 'newItem')}
        aria-label="Add item"
        className="fixed right-4 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-20 grid size-14 place-items-center rounded-full bg-go text-on-go shadow-lg hover:bg-go-hover lg:hidden"
      >
        <Icon icon={Plus} className="size-7" strokeWidth={2.4} />
      </Link>
    </>
  );
}
