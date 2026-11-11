import type { CompanyId } from '@pilotbin/shared';

/**
 * Finding which of the person's companies a scanned item belongs to (D-179 §4). Only the
 * caller's own active companies are asked, so the page can't be used to probe other tenants;
 * the rules (S-2, S-3) are the real guard.
 *
 * - `active`: the item exists, parses and is active: open it.
 * - `inactive`: it exists but is archived: "not found", like everything below.
 * - `missing`: no such item in that company.
 * - `refused`: the rules refused the read (a membership mirror that lags a removal).
 */
export type ItemProbe = 'active' | 'inactive' | 'missing' | 'refused';

/** Companies asked at once; a person in more is asked in rounds. */
export const PROBE_BATCH = 20;

/**
 * The company holding the active item, or null when none does (one "not found" for every
 * reason). A probe that fails for any other reason (offline, unavailable) rejects, so the page
 * shows its load error rather than a wrong "not found". Item IDs are unique, so at most one
 * company matches; the first in the list wins if that were ever not so.
 */
export async function resolveScan(
  companyIds: readonly CompanyId[],
  probe: (companyId: CompanyId) => Promise<ItemProbe>,
): Promise<CompanyId | null> {
  for (let start = 0; start < companyIds.length; start += PROBE_BATCH) {
    const batch = companyIds.slice(start, start + PROBE_BATCH);
    const results = await Promise.all(batch.map((companyId) => probe(companyId)));
    const index = results.indexOf('active');
    if (index !== -1) return batch[index] ?? null;
  }
  return null;
}
