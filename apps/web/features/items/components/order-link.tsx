import { normalizeOrderLink, orderLinkHost } from '@pilotbin/shared';
import { ExternalLink } from 'lucide-react';

import { Icon } from '../../../components/ui/icons';

/**
 * An item's order link (D-097), shown by its host only (e.g. "amazon.ca"), in a new tab, with no
 * referrer and `nofollow`. The address is checked again here before it becomes an href, so a
 * malformed stored value renders nothing rather than a link. Text only: never HTML.
 */
function safeHref(orderLink: string | undefined): string | null {
  if (orderLink === undefined) return null;
  const result = normalizeOrderLink(orderLink);
  return result.ok ? result.href : null;
}

const NEW_TAB = { target: '_blank', rel: 'noopener noreferrer nofollow' } as const;

/** The Details row's link: the host, marked as opening a new tab. */
export function OrderLinkText({ orderLink }: { orderLink: string | undefined }) {
  const href = safeHref(orderLink);
  if (href === null) return null;
  return (
    <a
      href={href}
      {...NEW_TAB}
      className="inline-flex min-h-11 items-center gap-1.5 font-medium break-all text-link underline underline-offset-2"
    >
      {orderLinkHost(href)}
      <Icon icon={ExternalLink} className="size-4 flex-none" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** The stock section's button, for a Low or Out of stock item. */
export function WhereToOrder({ orderLink }: { orderLink: string | undefined }) {
  const href = safeHref(orderLink);
  if (href === null) return null;
  return (
    <a
      href={href}
      {...NEW_TAB}
      className="inline-flex min-h-12 items-center justify-center gap-2 rounded-control border border-border-strong bg-surface px-5 font-semibold text-fg hover:bg-surface-sunken sm:w-auto"
    >
      <Icon icon={ExternalLink} className="size-5 flex-none" />
      <span>
        Where to order <span className="font-normal text-fg-muted">· {orderLinkHost(href)}</span>
      </span>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
