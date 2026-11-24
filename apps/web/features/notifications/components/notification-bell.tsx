'use client';

import type { CompanyId } from '@pilotbin/shared';
import { Bell } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { MenuButton } from '../../../components/ui/menu-button';
import { badgeText, bellAnnouncement, bellEntries, bellLabel } from '../bell-sources';
import { readOnlyReasonOf, useCompanyEntitlement } from '../../company/entitlement-context';
import { useNotifications } from '../notifications-context';

const FACE =
  'relative grid size-11 flex-none place-items-center rounded-full text-on-chrome hover:bg-surface-sunken';

/**
 * The header's bell (D-118), beside the account menu, only when there is something to act on: the
 * items this person has to confirm and, for a manager, the open requests and the requests with
 * new answers since they last looked (D-121), and a manager's low-stock reports and overdue
 * orders (D-126). A badge shows the total
 * in text (at most "99+"); the button's name says each count and kind. One kind: a link straight
 * to its page; more: a small menu with each. Unknown counts (still loading, or failed) are left
 * out. A change after the first load is said in a polite live region; the first is not. Hidden
 * while the company is deactivated (D-120): nothing in it can be acted on.
 */
export function NotificationBell({ companyId }: { companyId: CompanyId }) {
  const shared = useNotifications();
  const toConfirm = shared?.toConfirm.state ?? { status: 'loading' as const };
  const open = shared?.openRequests ?? null;
  const answers = shared?.requestAnswers ?? null;
  const reports = shared?.lowStockReports ?? null;
  const overdue = shared?.ordersOverdue ?? null;
  const entries = bellEntries(companyId, {
    toConfirm: toConfirm.status === 'ready' ? toConfirm.value : null,
    openRequests: open?.status === 'ready' ? open.value : null,
    requestAnswers: answers?.status === 'ready' ? answers.value : null,
    lowStockReports: reports?.status === 'ready' ? reports.value : null,
    ordersOverdue: overdue?.status === 'ready' ? overdue.value : null,
  });
  // Settled once every source it waits for has answered (or failed).
  const settled =
    toConfirm.status !== 'loading' &&
    open?.status !== 'loading' &&
    answers?.status !== 'loading' &&
    reports?.status !== 'loading' &&
    overdue?.status !== 'loading';
  const said = settled ? bellAnnouncement(entries) : null;

  const [announcement, setAnnouncement] = useState('');
  const previous = useRef<string | null>(null);
  useEffect(() => {
    if (said === null) return;
    if (previous.current !== null && previous.current !== said) setAnnouncement(said);
    previous.current = said;
  }, [said]);

  const face = (
    <>
      <Icon icon={Bell} className="size-6" />
      <span
        aria-hidden="true"
        className="absolute -top-0.5 -right-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-attention px-1 text-xs leading-none font-bold text-on-attention tabular-nums ring-2 ring-chrome"
      >
        {badgeText(entries)}
      </span>
    </>
  );
  const [only] = entries;
  // Nothing can be acted on in a deactivated company (D-120): no bell.
  const hidden = readOnlyReasonOf(useCompanyEntitlement().entitlement) === 'deactivated';

  return (
    <div className="flex items-center">
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {hidden ? null : entries.length === 1 && only !== undefined ? (
        // Like the navigation, inside the running app; the shell reads the counts again for the
        // new page (D-206).
        <Link href={only.href} aria-label={bellLabel(entries)} className={FACE}>
          {face}
        </Link>
      ) : entries.length > 1 ? (
        <MenuButton
          label={bellLabel(entries)}
          actions={entries.map((entry) => ({
            label: entry.text,
            href: entry.href,
          }))}
          face={face}
          faceClassName={FACE}
        />
      ) : null}
    </div>
  );
}
