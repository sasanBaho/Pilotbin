'use client';

import type { CompanyId } from '@pilotbin/shared';
import { ChevronRight, ClipboardCheck } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { memberRequestsApi } from '../api/member-requests';
import { itemsToConfirmText } from '../member-lines';

/**
 * How many items wait for this person to confirm (D-093, D-111), read now and again whenever the
 * page comes back into view (aggregations aren't live). null until known, and on any failure:
 * the banner then stays hidden rather than guessing.
 */
export function useItemsToConfirm(companyId: CompanyId): number | null {
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    if (uid === null) return undefined;
    let current = true;
    const load = () => {
      memberRequestsApi
        .itemsToConfirm(companyId, uid)
        .then((n) => {
          if (current) setCount(n);
        })
        .catch(() => {
          if (current) setCount(null);
        });
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      current = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [companyId, uid]);
  return count;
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
