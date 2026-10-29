import type { ReactNode } from 'react';

import { Icon, type LucideIcon } from '../../../components/ui/icons';

/**
 * The dashboard's accents (D-118): each box its own hue, as a tint, a 2 px edge, an icon and text
 * (tokens in globals.css, contrast checked by theme-contrast.test.ts). Active items green, low
 * stock amber, out of stock rose, items to confirm blue, open requests violet. Colour never says
 * anything alone: the words and numbers do.
 */
export type Accent = 'active' | 'low' | 'out' | 'confirm' | 'requests';

/**
 * `soft`: the stock cards (D-121, owner): the tint, a 60% edge (decorative; the words and the
 * number say everything) and neutral ink for the number and words.
 */
export const ACCENTS: Record<Accent, { box: string; soft: string; icon: string; chip: string }> = {
  active: {
    box: 'border-box-active-border bg-box-active-bg text-box-active-fg',
    soft: 'border-box-active-border/60 bg-box-active-bg text-box-ink',
    icon: 'text-box-active-icon',
    chip: 'border-box-active-border bg-box-active-bg text-box-active-fg',
  },
  low: {
    box: 'border-box-low-border bg-box-low-bg text-box-low-fg',
    soft: 'border-box-low-border/60 bg-box-low-bg text-box-ink',
    icon: 'text-box-low-icon',
    chip: 'border-box-low-border bg-box-low-bg text-box-low-fg',
  },
  out: {
    box: 'border-box-out-border bg-box-out-bg text-box-out-fg',
    soft: 'border-box-out-border/60 bg-box-out-bg text-box-ink',
    icon: 'text-box-out-icon',
    chip: 'border-box-out-border bg-box-out-bg text-box-out-fg',
  },
  confirm: {
    box: 'border-box-confirm-border bg-box-confirm-bg text-box-confirm-fg',
    soft: 'border-box-confirm-border/60 bg-box-confirm-bg text-box-ink',
    icon: 'text-box-confirm-icon',
    chip: 'border-box-confirm-border bg-box-confirm-bg text-box-confirm-fg',
  },
  requests: {
    box: 'border-box-requests-border bg-box-requests-bg text-box-requests-fg',
    soft: 'border-box-requests-border/60 bg-box-requests-bg text-box-ink',
    icon: 'text-box-requests-icon',
    chip: 'border-box-requests-border bg-box-requests-bg text-box-requests-fg',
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
