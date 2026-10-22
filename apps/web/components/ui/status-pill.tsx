import { ITEM_STATUS_LABELS, type ItemStatus } from '@pilotbin/shared';

const TONES: Record<ItemStatus, { pill: string; dot: string }> = {
  ok: { pill: 'bg-surface-sunken text-fg', dot: 'bg-fg-muted' },
  low: { pill: 'border border-low-border bg-low-bg text-low-fg', dot: 'bg-low-icon' },
  out: { pill: 'bg-out-bg text-out-fg', dot: 'bg-out-fg' },
  archived: { pill: 'bg-disabled-bg text-fg-muted', dot: 'bg-fg-muted' },
};

/** An item's stock status: a dot and its text label, never colour alone (D-078, D-079). */
export function StatusPill({ status }: { status: ItemStatus }) {
  const tone = TONES[status];
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-semibold whitespace-nowrap ${tone.pill}`}
    >
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${tone.dot}`} />
      {ITEM_STATUS_LABELS[status]}
    </span>
  );
}
