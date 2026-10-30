import type { RestockBadge } from '../restock-messages';

const DOT: Record<RestockBadge['kind'], string> = {
  reported: 'bg-fg-muted',
  ordered: 'bg-success-fg',
  overdue: 'bg-attention',
};

/**
 * The item's restock state in a pill (D-126; dot colours D-127): a dot and words ("Reported", "Ordered · Thu 5 Nov",
 * "Overdue · was due Thu 5 Nov"). The dot is decorative; the words say it all, never colour alone.
 */
export function RestockBadgeView({ badge }: { badge: RestockBadge }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border-strong bg-surface px-2.5 py-0.5 text-xs font-semibold text-fg">
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${DOT[badge.kind]}`} />
      {badge.text}
    </span>
  );
}
