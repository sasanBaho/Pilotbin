'use client';

import type { CompanyId, ItemDoc } from '@pilotbin/shared';
import { useEffect, useState } from 'react';

import { useAuth } from '../../auth/auth-provider';
import { memberRequestsApi } from '../api/member-requests';
import type { RequestEntry } from '../member-lines';

/**
 * The open request an item is waiting on, when it is meant for this person (D-093, D-111): read
 * only for an item with `pendingConfirm`, by its stored request ID with each audience key. null
 * otherwise, while reading, and on any failure: the item page then shows no request, and its
 * stock changes never wait on this.
 */
export function useItemRequest(companyId: CompanyId, item: ItemDoc | null): RequestEntry | null {
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const pointer = item?.pendingConfirm === true ? (item.confirmRequestId ?? null) : null;
  const [entry, setEntry] = useState<RequestEntry | null>(null);
  useEffect(() => {
    setEntry(null);
    if (uid === null || pointer === null) return undefined;
    let current = true;
    memberRequestsApi
      .requestForItem(companyId, uid, pointer)
      .then((found) => {
        if (current) setEntry(found);
      })
      .catch(() => {
        if (current) setEntry(null);
      });
    return () => {
      current = false;
    };
  }, [companyId, uid, pointer]);
  return entry;
}
