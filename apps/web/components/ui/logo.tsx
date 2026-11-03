/**
 * The Pilotbin logo (D-150): five rounded blocks on a 2 × 3 grid that read as a "P": three
 * graphite squares down the left, a grey and an orange block to their right. No tile behind it.
 * Its colours are tokens, so it stays visible in the dark theme. Decorative: the name "Pilotbin"
 * always appears beside it, or the holder carries its own accessible name.
 */
export function LogoMark({ className = 'h-10 w-auto' }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 1500 2000"
      data-logo="pilotbin"
      className={`flex-none ${className}`}
    >
      <rect x="0" y="0" width="583" height="583" rx="125" className="fill-brand-mark" />
      <rect x="708" y="0" width="792" height="583" rx="125" className="fill-brand-mark-soft" />
      <rect x="0" y="708" width="583" height="583" rx="125" className="fill-brand-mark" />
      <rect x="708" y="708" width="792" height="583" rx="125" className="fill-brand-mark-accent" />
      <rect x="0" y="1416" width="583" height="584" rx="125" className="fill-brand-mark" />
    </svg>
  );
}
