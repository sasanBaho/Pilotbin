import {
  itemDocSchema,
  usageMonthDocSchema,
  type CompanyId,
  type UsageMonthDoc,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getAggregateFromServer,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  sum,
  where,
  type DocumentSnapshot,
} from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';

/**
 * The managers' cost cards (D-195 v1): reads of `usageMonths` only, which the rules give active
 * managers alone. Each month's total is one `sum()` (about one read per 1,000 item-months); the
 * counts are `count()`s; the item lists read their month documents and one item each for its name.
 */

const months = (companyId: CompanyId) => collection(getDb(), 'companies', companyId, 'usageMonths');

/** Each month's material cost (used, priced), in minor units, in the order given. */
async function monthTotals(companyId: CompanyId, keys: readonly string[]): Promise<number[]> {
  return Promise.all(
    keys.map(async (month) => {
      const snapshot = await getAggregateFromServer(
        query(months(companyId), where('month', '==', month)),
        { total: sum('usedCostMinor') },
      );
      return snapshot.data().total;
    }),
  );
}

export interface MonthCoverage {
  /** Items with a stock change that month. */
  changed: number;
  /** Of those, the ones with units used and no unit cost. */
  unpriced: number;
}

/** "N of M": two `count()`s on the month (the second on `(month, usedUnpriced)`). */
async function monthCoverage(companyId: CompanyId, month: string): Promise<MonthCoverage> {
  const [changed, unpriced] = await Promise.all([
    getCountFromServer(query(months(companyId), where('month', '==', month))),
    getCountFromServer(
      query(months(companyId), where('month', '==', month), where('usedUnpriced', '>', 0)),
    ),
  ]);
  return { changed: changed.data().count, unpriced: unpriced.data().count };
}

export interface CostRow {
  itemId: string;
  /** The item's name now; null when it can't be read (deleted since). */
  name: string | null;
  month: UsageMonthDoc;
}

/** The names, one read per item; an item that can't be read keeps its row without a name. */
async function withNames(
  companyId: CompanyId,
  docs: readonly DocumentSnapshot[],
): Promise<CostRow[]> {
  const rows = docs.flatMap((d) => {
    const parsed = usageMonthDocSchema.safeParse(d.data());
    return parsed.success ? [parsed.data] : [];
  });
  return Promise.all(
    rows.map(async (month) => {
      try {
        const item = await getDoc(doc(getDb(), 'companies', companyId, 'items', month.itemId));
        const parsed = itemDocSchema.safeParse(item.data());
        return { itemId: month.itemId, name: parsed.success ? parsed.data.name : null, month };
      } catch {
        return { itemId: month.itemId, name: null, month };
      }
    }),
  );
}

export interface CostPage {
  rows: CostRow[];
  /** Pass to read the next page; null when there is none. */
  next: DocumentSnapshot | null;
}

/** The month's items by cost, most first; only those with a cost. `size` per page. */
async function itemsByCost(
  companyId: CompanyId,
  month: string,
  size: number,
  after: DocumentSnapshot | null = null,
): Promise<CostPage> {
  const snapshot = await getDocs(
    query(
      months(companyId),
      where('month', '==', month),
      where('usedCostMinor', '>', 0),
      orderBy('usedCostMinor', 'desc'),
      ...(after === null ? [] : [startAfter(after)]),
      limit(size + 1),
    ),
  );
  const page = snapshot.docs.slice(0, size);
  return {
    rows: await withNames(companyId, page),
    next: snapshot.docs.length > size ? (page.at(-1) ?? null) : null,
  };
}

/** The month's items used without a unit cost (at most `size`), for "Add unit costs". */
async function unpricedItems(companyId: CompanyId, month: string, size = 20): Promise<CostRow[]> {
  const snapshot = await getDocs(
    query(
      months(companyId),
      where('month', '==', month),
      where('usedUnpriced', '>', 0),
      limit(size),
    ),
  );
  return withNames(companyId, snapshot.docs);
}

/**
 * Every item's month document for these months (a range of at most 3 months, or a long range's
 * two partial edge months): one list per 30 months (`in`'s limit), on the automatic index.
 * About one read per item used in each month.
 */
async function monthDocs(companyId: CompanyId, keys: readonly string[]): Promise<UsageMonthDoc[]> {
  const out: UsageMonthDoc[] = [];
  for (let i = 0; i < keys.length; i += 30) {
    const snapshot = await getDocs(
      query(months(companyId), where('month', 'in', keys.slice(i, i + 30))),
    );
    for (const d of snapshot.docs) {
      const parsed = usageMonthDocSchema.safeParse(d.data());
      if (parsed.success) out.push(parsed.data);
    }
  }
  return out;
}

/** Items' names now, one read each; one that can't be read (deleted since) maps to null. */
async function itemNames(
  companyId: CompanyId,
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  const pairs = await Promise.all(
    ids.map(async (id): Promise<[string, string | null]> => {
      try {
        const item = await getDoc(doc(getDb(), 'companies', companyId, 'items', id));
        const parsed = itemDocSchema.safeParse(item.data());
        return [id, parsed.success ? parsed.data.name : null];
      } catch {
        return [id, null];
      }
    }),
  );
  return new Map(pairs);
}

/** The cost cards' reads (component tests replace this module). */
export const costApi = {
  monthTotals,
  monthCoverage,
  itemsByCost,
  unpricedItems,
  monthDocs,
  itemNames,
};
