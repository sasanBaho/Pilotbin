/**
 * The Block P mark (D-126): nine rounded blocks on a 3 × 4 grid that read as a "P". Drawn in
 * `currentColor`, so it takes the colour of whatever holds it. Decorative: the name "Pilotbin"
 * always appears beside it, or the holder carries its own accessible name.
 */
const BLOCKS: Array<[number, number]> = [
  [0, 0],
  [1, 0],
  [2, 0],
  [0, 1],
  [2, 1],
  [0, 2],
  [1, 2],
  [2, 2],
  [0, 3],
];

export function BlockPMark({ className = 'h-5 w-auto' }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 62 84"
      fill="currentColor"
      data-logo="block-p"
      className={className}
    >
      {BLOCKS.map(([col, row]) => (
        <rect
          key={`${String(col)}-${String(row)}`}
          x={col * 22}
          y={row * 22}
          width="18"
          height="18"
          rx="4"
        />
      ))}
    </svg>
  );
}

/** The mark in its tangerine tile, as on the chrome and the sign-in screens. */
export function LogoTile({ className = 'size-9' }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`grid flex-none place-items-center rounded-tile bg-brand-tile text-brand-tile-fg ${className}`}
    >
      <BlockPMark className="h-[56%] w-auto" />
    </span>
  );
}
