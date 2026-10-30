import type { ReactNode } from 'react';

import { Icon, type LucideIcon } from '../../../components/ui/icons';

/**
 * The dashboard's accents (D-118): each box its own hue, as a tint, a 2 px edge, an icon and text
 * (tokens in globals.css, contrast checked by theme-contrast.test.ts). Items to confirm blue, open
 * requests violet; the Low and Out chips amber and rose. The Stock row (D-124, owner) takes the
 * Inventory check family: active blue, low indigo, out violet. Colour never says anything alone:
 * the words and numbers do.
 */
export type Accent = 'active' | 'low' | 'out' | 'confirm' | 'requests' | 'indigo';

/** `tile`: the Stock row's small icon tile (D-124): the tint and a 1 px edge. */
export const ACCENTS: Record<Accent, { box: string; tile: string; icon: string; chip: string }> = {
  active: {
    box: 'border-box-active-border bg-box-active-bg text-box-active-fg',
    tile: 'border-box-active-border/40 bg-box-active-bg',
    icon: 'text-box-active-icon',
    chip: 'border-box-active-border bg-box-active-bg text-box-active-fg',
  },
  low: {
    box: 'border-box-low-border bg-box-low-bg text-box-low-fg',
    tile: 'border-box-low-border/40 bg-box-low-bg',
    icon: 'text-box-low-icon',
    chip: 'border-box-low-border bg-box-low-bg text-box-low-fg',
  },
  out: {
    box: 'border-box-out-border bg-box-out-bg text-box-out-fg',
    tile: 'border-box-out-border/40 bg-box-out-bg',
    icon: 'text-box-out-icon',
    chip: 'border-box-out-border bg-box-out-bg text-box-out-fg',
  },
  confirm: {
    box: 'border-box-confirm-border bg-box-confirm-bg text-box-confirm-fg',
    tile: 'border-box-confirm-border/40 bg-box-confirm-bg',
    icon: 'text-box-confirm-icon',
    chip: 'border-box-confirm-border bg-box-confirm-bg text-box-confirm-fg',
  },
  requests: {
    box: 'border-box-requests-border bg-box-requests-bg text-box-requests-fg',
    tile: 'border-box-requests-border/40 bg-box-requests-bg',
    icon: 'text-box-requests-icon',
    chip: 'border-box-requests-border bg-box-requests-bg text-box-requests-fg',
  },
  indigo: {
    box: 'border-box-indigo-border bg-box-indigo-bg text-box-indigo-fg',
    tile: 'border-box-indigo-border/40 bg-box-indigo-bg',
    icon: 'text-box-indigo-icon',
    chip: 'border-box-indigo-border bg-box-indigo-bg text-box-indigo-fg',
  },
};

/** A section's heading with its accent icon (decorative; the heading's name is its words). */
export function SectionHeading({
  id,
  accent,
  icon,
  children,
}: {
  id: string;
  accent: Accent;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <h2 id={id} className="flex items-center gap-2 text-lg font-bold text-fg">
      <span
        aria-hidden="true"
        className={`grid size-8 flex-none place-items-center rounded-tile border ${ACCENTS[accent].chip}`}
      >
        <Icon icon={icon} className={`size-5 ${ACCENTS[accent].icon}`} />
      </span>
      {children}
    </h2>
  );
}

/** A small status chip: its words in the accent's colours ("Out", "Low"). */
export function StatusChip({ accent, children }: { accent: Accent; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 text-xs leading-5 font-semibold ${ACCENTS[accent].chip}`}
    >
      {children}
    </span>
  );
}
