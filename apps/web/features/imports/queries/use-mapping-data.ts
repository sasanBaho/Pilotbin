'use client';

import type { CompanyId, ImportSheetPreviewDoc } from '@pilotbin/shared';
import { useCallback, useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { fetchSavedMappings, fetchSheetPreview, type SavedMapping } from './import-reads';

export type SheetRows = ImportSheetPreviewDoc['rows'];

/**
 * What Sheet and Columns read (D-159 §11): each viewed sheet's first rows once (one read; a sheet
 * past the first ten has none, `[]`), and the saved mappings once (at most 20), again after a save
 * or delete. A failed read leaves the rows empty and the mappings empty; the steps still work.
 */
export function useMappingData(companyId: CompanyId, jobId: string, sheetIndex: number | null) {
  const [sheets, setSheets] = useState<ReadonlyMap<number, SheetRows>>(new Map());
  const [saved, setSaved] = useState<readonly SavedMapping[] | null>(null);

  useEffect(() => {
    if (sheetIndex === null || sheets.has(sheetIndex)) return undefined;
    let live = true;
    fetchSheetPreview(getDb(), companyId, jobId, sheetIndex).then(
      (doc) => {
        if (live) setSheets((m) => new Map(m).set(sheetIndex, doc?.rows ?? []));
      },
      () => {
        if (live) setSheets((m) => new Map(m).set(sheetIndex, []));
      },
    );
    return () => {
      live = false;
    };
  }, [companyId, jobId, sheetIndex, sheets]);

  const reloadSaved = useCallback(() => {
    fetchSavedMappings(getDb(), companyId).then(setSaved, () => {
      setSaved([]);
    });
  }, [companyId]);
  useEffect(reloadSaved, [reloadSaved]);

  return {
    rowsOf: (index: number | null) => (index === null ? null : (sheets.get(index) ?? null)),
    saved,
    reloadSaved,
  };
}
