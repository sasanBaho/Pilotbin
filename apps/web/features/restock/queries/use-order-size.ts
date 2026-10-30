'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useEffect, useState } from 'react';

import { restockApi } from '../api/restock-client';

/**
 * How many items were ordered together with this one (D-125 §3.3: "Ordered with 4 other items"):
 * one read of the order group, only when the request has one. Null until read, or if unreadable.
 */
export function useOrderSize(companyId: CompanyId, orderId: string | null): number | null {
  const [size, setSize] = useState<{ orderId: string; count: number } | null>(null);
  useEffect(() => {
    if (orderId === null) return undefined;
    let live = true;
    restockApi.readOrderSize(companyId, orderId).then(
      (count) => {
        if (live && count !== null) setSize({ orderId, count });
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [companyId, orderId]);
  return size !== null && size.orderId === orderId ? size.count : null;
}
