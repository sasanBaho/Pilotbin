'use client';

import type { CompanyId } from '@pilotbin/shared';
import { FileDown } from 'lucide-react';
import { useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { ExportDialog } from './export-dialog';

/**
 * Opens "Export to Excel" (D-173). Managers only: the pages show it to managers, and the server
 * refuses anyone else. It stays on when the company is read-only or blocked: exporting is how the
 * data leaves (D-018, U-006). `label` is the Items header's "Export" or the blocked screen's
 * "Export to Excel"; `variant` matches the page's other buttons.
 */
export function ExportButton({
  companyId,
  label,
  variant,
  onSaved,
}: {
  companyId: CompanyId;
  label: string;
  variant: 'pill' | 'primary';
  onSaved: (fileName: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const className =
    variant === 'pill'
      ? 'inline-flex min-h-12 items-center gap-2 rounded-full border border-control-border bg-surface px-4 font-bold text-fg hover:bg-surface-sunken'
      : 'inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full border border-control-border bg-surface px-4 py-3 font-semibold text-fg hover:bg-surface-sunken';
  return (
    <>
      <button
        type="button"
        className={className}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon icon={FileDown} className="size-[18px] flex-none" strokeWidth={2.2} />
        {label}
      </button>
      <ExportDialog
        companyId={companyId}
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        onSaved={(fileName) => {
          setOpen(false);
          onSaved(fileName);
        }}
      />
    </>
  );
}
