import { usagePeriods, type UsagePeriod } from '@pilotbin/shared';
import { collection, query, sum, Timestamp, where, type Firestore } from 'firebase/firestore';

/**
 * The Usage card's reads (D-101): one sum aggregation per period over an item's movements, on
 * the one composite index (itemId, usage.at, then the four amounts). All four sums are asked for
 * every time: the index was built for exactly that set (the pilotbin-dev probe). The rules tests
 * run this same query. Pure: no app state.
 */
export const USAGE_SUMS = {
  used: sum('usage.used'),
  received: sum('usage.received'),
  countedLower: sum('usage.countedLower'),
  countedHigher: sum('usage.countedHigher'),
};

export function usageQuery(
  db: Firestore,
  companyId: string,
  itemId: string,
  period: { from: number; to: number },
) {
  return query(
    collection(db, 'companies', companyId, 'stockMovements'),
    where('itemId', '==', itemId),
    where('usage.at', '>=', Timestamp.fromMillis(period.from)),
    where('usage.at', '<', Timestamp.fromMillis(period.to)),
  );
}

export const USAGE_PERIODS: readonly UsagePeriod[] = ['thisMonth', 'lastMonth', 'thisYear'];
export { usagePeriods };
