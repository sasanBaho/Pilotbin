import { companyDocSchema } from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';

import type { CompanyContext } from '../../../core/company-context';
import { companyDoc } from '../../../core/repo';
import { emptyReplanTotals, replanItemAnalytics } from './analytics-replan';

/**
 * After a cost is added to an item that had none (updateItem): re-plans that item, so its changes
 * made without a cost count at this one (the first-cost rule). Logged, never thrown: the save
 * stands either way. The log line has the outcome and the item ID only.
 */
export async function replanAfterCostAdded(context: CompanyContext, itemId: string): Promise<void> {
  try {
    const company = companyDocSchema.parse((await companyDoc(context).get()).data());
    const totals = emptyReplanTotals();
    await replanItemAnalytics(
      companyDoc(context),
      itemId,
      { timezone: company.timezone, currency: company.settings.currency ?? 'USD' },
      true,
      totals,
    );
    if (totals.changedMeanwhile > 0 || totals.unreadable > 0) {
      logger.warn('usageCosts', { outcome: 'replan_incomplete', itemId });
    }
  } catch {
    logger.warn('usageCosts', { outcome: 'replan_failed', itemId });
  }
}
