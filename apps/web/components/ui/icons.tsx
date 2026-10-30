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

/**
 * The app's sections and their icons (D-118): each its own hue, a light tile with the icon in it
 * (navigation and page headers). `strong` is the current page's filled tile; `bar` its edge bar.
 */
export const SECTIONS = {
  home: {
    icon: House,
    tile: 'bg-tile-home text-tile-home-fg',
    strong: 'bg-tile-home-strong text-on-tile-strong',
    bar: 'bg-tile-home-strong',
  },
  items: {
    icon: Package,
    tile: 'bg-tile-items text-tile-items-fg',
    strong: 'bg-tile-items-strong text-on-tile-strong',
    bar: 'bg-tile-items-strong',
  },
  catalog: {
    icon: LayoutGrid,
    tile: 'bg-tile-catalog text-tile-catalog-fg',
    strong: 'bg-tile-catalog-strong text-on-tile-strong',
    bar: 'bg-tile-catalog-strong',
  },
  activity: {
    icon: Clock,
    tile: 'bg-tile-activity text-tile-activity-fg',
    strong: 'bg-tile-activity-strong text-on-tile-strong',
    bar: 'bg-tile-activity-strong',
  },
  members: {
    icon: Users,
    tile: 'bg-tile-members text-tile-members-fg',
    strong: 'bg-tile-members-strong text-on-tile-strong',
    bar: 'bg-tile-members-strong',
  },
  settings: {
    icon: Settings,
    tile: 'bg-tile-settings text-tile-settings-fg',
    strong: 'bg-tile-settings-strong text-on-tile-strong',
    bar: 'bg-tile-settings-strong',
  },
} as const;
export type Section = keyof typeof SECTIONS;

/**
 * A section's icon in its tinted rounded tile. `current` fills the tile with the section's strong
 * hue (the current page; never shown by colour alone, the navigation adds bold and an edge bar).
 */
export function SectionTile({
  section,
  current = false,
  className = 'size-9 rounded-tile',
  iconClassName,
}: {
  section: Section;
  current?: boolean;
  className?: string;
  /** The icon's own colour, over the tile's (a page header, D-124). */
  iconClassName?: string | undefined;
}) {
  const { icon, tile, strong } = SECTIONS[section];
  return (
    <span
      aria-hidden="true"
      className={`grid flex-none place-items-center ${current ? strong : tile} ${className}`}
    >
      {iconClassName === undefined ? (
        <Icon icon={icon} />
      ) : (
        <Icon icon={icon} className={iconClassName} />
      )}
    </span>
  );
}

/**
 * "+ / −" (D-119): a plus, a slash and a minus, evenly spaced and bold, on the Update buttons.
 * Decorative, like every icon here: the button's name stays "Update".
 */
export function PlusMinusIcon({ className = 'h-4 w-8' }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 32 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.6}
      strokeLinecap="round"
      data-icon="plus-slash-minus"
      className={className}
    >
      <path d="M2 8h8M6 4v8" />
      <path d="M14 13l4-10" />
      <path d="M22 8h8" />
    </svg>
  );
}
