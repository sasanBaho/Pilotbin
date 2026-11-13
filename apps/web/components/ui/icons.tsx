import {
  Clock,
  House,
  LayoutGrid,
  Package,
  ScanQrCode,
  Settings,
  Users,
  type LucideIcon,
} from 'lucide-react';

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
 * The app's sections and their icons. Every section shares one neutral tile (D-127, replacing
 * D-118's hue per section); `strong` is the current page's tangerine tile and `bar` its edge bar.
 */
const TILE = 'bg-tile text-tile-fg';
const STRONG = 'bg-tile-strong text-on-tile-strong';
const BAR = 'bg-tile-strong';

export const SECTIONS = {
  home: { icon: House, tile: TILE, strong: STRONG, bar: BAR },
  items: { icon: Package, tile: TILE, strong: STRONG, bar: BAR },
  scan: { icon: ScanQrCode, tile: TILE, strong: STRONG, bar: BAR },
  catalog: { icon: LayoutGrid, tile: TILE, strong: STRONG, bar: BAR },
  activity: { icon: Clock, tile: TILE, strong: STRONG, bar: BAR },
  members: { icon: Users, tile: TILE, strong: STRONG, bar: BAR },
  settings: { icon: Settings, tile: TILE, strong: STRONG, bar: BAR },
} as const;
export type Section = keyof typeof SECTIONS;

/**
 * A section's icon in its rounded tile. `current` fills the tile in tangerine (the current page;
 * never shown by colour alone, the navigation adds bold and aria-current).
 */
export function SectionTile({
  section,
  current = false,
  quiet = false,
  className = 'size-9 rounded-tile',
  iconClassName,
}: {
  section: Section;
  current?: boolean;
  /** No tile behind the icon unless current (the navigation, D-127). */
  quiet?: boolean;
  className?: string;
  /** The icon's own colour, over the tile's (a page header, D-124). */
  iconClassName?: string | undefined;
}) {
  const { icon, tile, strong } = SECTIONS[section];
  const face = current ? strong : quiet ? 'text-on-chrome-muted' : tile;
  return (
    <span aria-hidden="true" className={`grid flex-none place-items-center ${face} ${className}`}>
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
