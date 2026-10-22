import { Clock, House, LayoutGrid, Package, Settings, Users, type LucideIcon } from 'lucide-react';

/**
 * Icons (D-078): lucide-react, imported by name so the bundle keeps only what is used. Every
 * icon here is decorative (aria-hidden): a control that shows only an icon must carry its own
 * aria-label, and colour never carries meaning alone.
 */
export type { LucideIcon };

export function Icon({
  icon: Glyph,
  className = 'size-5',
  strokeWidth = 1.8,
}: {
  icon: LucideIcon;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <Glyph aria-hidden="true" focusable="false" strokeWidth={strokeWidth} className={className} />
  );
}

/** The app's sections and their icons: one tinted tile each (navigation and page headers). */
export const SECTIONS = {
  home: { icon: House, tile: 'bg-tile-home text-tile-home-fg' },
  items: { icon: Package, tile: 'bg-tile-items text-tile-items-fg' },
  catalog: { icon: LayoutGrid, tile: 'bg-tile-catalog text-tile-catalog-fg' },
  activity: { icon: Clock, tile: 'bg-tile-activity text-tile-activity-fg' },
  members: { icon: Users, tile: 'bg-tile-members text-tile-members-fg' },
  settings: { icon: Settings, tile: 'bg-tile-settings text-tile-settings-fg' },
} as const;
export type Section = keyof typeof SECTIONS;

/** A section's icon in its tinted rounded tile. `current` uses the primary colour instead. */
export function SectionTile({
  section,
  current = false,
  className = 'size-9 rounded-tile',
}: {
  section: Section;
  current?: boolean;
  className?: string;
}) {
  const { icon, tile } = SECTIONS[section];
  return (
    <span
      aria-hidden="true"
      className={`grid flex-none place-items-center ${current ? 'bg-primary text-on-primary' : tile} ${className}`}
    >
      <Icon icon={icon} />
    </span>
  );
}
