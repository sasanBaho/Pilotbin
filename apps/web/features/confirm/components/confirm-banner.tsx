'use client';

import type { CompanyId } from '@pilotbin/shared';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { useCardValue } from '../../dashboard/queries/use-card-value';
import { useNotifications } from '../../notifications/notifications-context';
import { memberRequestsApi } from '../api/member-requests';
import { itemsToConfirmText } from '../member-lines';

/**
 * How many items wait for this person to confirm (D-093, D-111): in the shell, the count it reads
 * once for the page and shares with the bell (D-118); a page rendered alone reads its own, now and
 * whenever the page comes back into view (aggregations aren't live). null until known, and on
 * any failure: the banner then stays hidden rather than guessing.
 */
export function useItemsToConfirm(companyId: CompanyId): number | null {
  const shared = useNotifications();
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const own = useCardValue(
    useCallback(() => memberRequestsApi.itemsToConfirm(companyId, uid ?? ''), [companyId, uid]),
    uid !== null && shared === null,
  );
  const { state } = shared?.toConfirm ?? own;
  return state.status === 'ready' ? state.value : null;
}

/**
 * "N items to confirm" on Items (every member) and Activity (managers), linking to the open
 * requests (D-093, D-109, D-111). Hidden at 0. A change of the count after the first is said in a
 * polite live region; the first count, on arrival, is not announced.
 */
export function ConfirmBanner({ companyId }: { companyId: CompanyId }) {
  const count = useItemsToConfirm(companyId);
  const [announcement, setAnnouncement] = useState('');
  const first = useRef<number | null>(null);
  useEffect(() => {
    if (count === null) return;
    if (first.current === null) {
      first.current = count;
      return;
    }
    setAnnouncement(count === 0 ? 'Nothing left to confirm.' : itemsToConfirmText(count));
  }, [count]);

  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {count !== null && count > 0 ? (
        <Link
          href={companyHref(companyId, 'toConfirm')}
          className="flex min-h-12 items-center gap-3 rounded-card border border-attention bg-attention-tint px-4 py-3 font-semibold text-attention-tint-fg hover:brightness-95"
        >
          <Icon icon={ClipboardCheck} className="size-5 shrink-0" />
          <span className="flex-1">{itemsToConfirmText(count)}</span>
          <Icon icon={ChevronRight} className="size-5 shrink-0" />
        </Link>
      ) : null}
    </>
  );
}
