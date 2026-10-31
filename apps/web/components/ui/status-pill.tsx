import { ITEM_STATUS_LABELS, type ItemStatus } from '@pilotbin/shared';

const TONES: Record<ItemStatus, { pill: string; dot: string }> = {
  ok: { pill: 'bg-success-bg text-success-fg', dot: 'bg-success-fg' },
  low: { pill: 'bg-low-bg text-low-fg', dot: 'bg-low-border' },
  out: { pill: 'bg-attention-tint text-attention-tint-fg', dot: 'bg-attention' },
  archived: { pill: 'bg-disabled-bg text-fg-muted', dot: 'bg-fg-muted' },
};

/**
 * An item's stock status: a dot and its text label, never colour alone (D-078, D-079). The
 * mock-up chips (D-132): green in stock, honey low, tangerine out.
 */
export function StatusPill({ status }: { status: ItemStatus }) {
  const tone = TONES[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-extrabold lg:text-[0.8125rem] whitespace-nowrap ${tone.pill}`}
    >
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${tone.dot}`} />
      {ITEM_STATUS_LABELS[status]}
    </span>
  );
}
