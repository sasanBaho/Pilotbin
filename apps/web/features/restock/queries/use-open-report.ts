'use client';

import type { CompanyId, PurchaseRequestDoc } from '@pilotbin/shared';
import { useCallback, useEffect, useState } from 'react';

import { restockApi } from '../api/restock-client';

export type OpenReport =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'ready'; id: string; request: PurchaseRequestDoc }
  | { state: 'error' };

/**
 * The item's open report or order (D-126): one read, only when the item points to one
 * (`procurement.requestId`); none otherwise. Read again when the pointer changes, or on `reload`.
 */
export function useOpenReport(companyId: CompanyId, requestId: string | undefined) {
  const [report, setReport] = useState<OpenReport>({ state: 'none' });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => {
    setGeneration((n) => n + 1);
  }, []);
  useEffect(() => {
    if (requestId === undefined) {
      setReport({ state: 'none' });
      return;
    }
    let live = true;
    setReport({ state: 'loading' });
    restockApi.readReport(companyId, requestId).then(
      (request) => {
        if (!live) return;
        setReport(
          request === null ? { state: 'error' } : { state: 'ready', id: requestId, request },
        );
      },
      () => {
        if (live) setReport({ state: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, requestId, generation]);
  return { report, reload };
}
