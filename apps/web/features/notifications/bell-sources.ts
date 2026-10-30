import type { CompanyId } from '@pilotbin/shared';

import { companyHref } from '../../lib/routes/company-href';
import { itemsToConfirmText } from '../confirm/member-lines';

/**
 * What the header's bell can point to (D-118). Each kind says its count in words and where it
 * leads; managers' restock lines joined in Phase 6 (D-126), Phase 9 notifications join later.
 */
export type BellKind =
  'toConfirm' | 'openRequests' | 'requestAnswers' | 'lowStockReports' | 'ordersOverdue';

export interface BellEntry {
  kind: BellKind;
  count: number;
  /** "3 items to confirm": the button's name, the menu item, and what changes say. */
  text: string;
  href: string;
}

/** "1 open request", "2 open requests". */
export const openRequestsText = (n: number) =>
  `${String(n)} open ${n === 1 ? 'request' : 'requests'}`;

/** "1 request with new answers", "2 requests with new answers" (D-121). */
export const requestAnswersText = (n: number) =>
  `${String(n)} ${n === 1 ? 'request' : 'requests'} with new answers`;

/** "1 low-stock report", "3 low-stock reports" (managers, D-126). */
export const lowStockReportsText = (n: number) =>
  `${String(n)} low-stock ${n === 1 ? 'report' : 'reports'}`;

/** "1 order overdue", "2 orders overdue" (managers, D-126). */
export const ordersOverdueText = (n: number) =>
  `${String(n)} ${n === 1 ? 'order' : 'orders'} overdue`;

/** The restock lines lead to their own tab of Items → Restock (D-128). */
const restockHref = (tab: 'reported' | 'on-order') => (c: CompanyId) =>
  companyHref(c, 'restock', { tab });

const KINDS: Record<BellKind, { text: (n: number) => string; href: (c: CompanyId) => string }> = {
  toConfirm: { text: itemsToConfirmText, href: (c) => companyHref(c, 'toConfirm') },
  openRequests: {
    text: openRequestsText,
    href: (c) => companyHref(c, 'activity', { view: 'requests' }),
  },
  requestAnswers: {
    text: requestAnswersText,
    href: (c) => companyHref(c, 'activity', { view: 'requests' }),
  },
  lowStockReports: { text: lowStockReportsText, href: restockHref('reported') },
  ordersOverdue: { text: ordersOverdueText, href: restockHref('on-order') },
};

/** The order entries are listed in: the person's own to-confirm first. */
const ORDER: readonly BellKind[] = [
  'toConfirm',
  'openRequests',
  'requestAnswers',
  'lowStockReports',
  'ordersOverdue',
];

/** The entries with something to act on; a count unknown (null) or 0 is left out. */
export function bellEntries(
  companyId: CompanyId,
  counts: Partial<Record<BellKind, number | null>>,
): BellEntry[] {
  return ORDER.flatMap((kind) => {
    const count = counts[kind];
    if (count === undefined || count === null || count <= 0) return [];
    return [{ kind, count, text: KINDS[kind].text(count), href: KINDS[kind].href(companyId) }];
  });
}

/** The badge: the total, at most "99+". */
export const BADGE_MAX = 99;
export const badgeText = (entries: readonly BellEntry[]) => {
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  return total > BADGE_MAX ? `${String(BADGE_MAX)}+` : String(total);
};

/** "Notifications, 3 items to confirm, 2 open requests". */
export const bellLabel = (entries: readonly BellEntry[]) =>
  ['Notifications', ...entries.map((entry) => entry.text)].join(', ');

/** What the live region says when the entries change after the first load. */
export const bellAnnouncement = (entries: readonly BellEntry[]) =>
  entries.length === 0 ? 'No notifications.' : `${bellLabel(entries)}.`;
