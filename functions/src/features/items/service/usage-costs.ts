import {
  addQuantities,
  companyDocSchema,
  correctionCost,
  itemCostDocSchema,
  movementCostDocSchema,
  nextUsageMonth,
  usageCost,
  usageDayKey,
  usageMonthDocSchema,
  usageMonthId,
  usageMonthKey,
  type CompanyDoc,
  type Currency,
  type MovementUsage,
  type Precision,
  type UsageCost,
  type UsageMonthFields,
} from '@pilotbin/shared';
import type { DocumentReference, Timestamp, Transaction } from 'firebase-admin/firestore';
import * as logger from 'firebase-functions/logger';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';
import { itemCostRef } from '../repo/item-cost-repo';
import { companyRef } from '../repo/item-repo';

/**
 * Usage analytics in the stock transactions (D-195): what a change cost
 * (`movementCosts/{movementId}`) and its item's month (`usageMonths/{itemId}_{YYYY-MM}`), written
 * whole from the month the transaction reads (`nextUsageMonth`, shared with the backfill).
 *
 * Every read here happens before the caller's first write (Firestore's rule for transactions):
 * call `prepareUsageCosts` among the reads, then the writer it returns among the writes.
 */

/** The company document, read once in the transaction (settings, zone and currency). */
export async function readCompanyInTransaction(
  tx: Transaction,
  context: CompanyContext,
): Promise<CompanyDoc> {
  const snapshot = await tx.get(companyRef(context));
  const parsed = companyDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
  return parsed.data;
}

/** The company's currency (D-136: missing means USD). */
export const companyCurrency = (company: CompanyDoc): Currency =>
  company.settings.currency ?? 'USD';

export function movementCostRef(context: CompanyContext, movementId: string): DocumentReference {
  return companyCollection(context, 'movementCosts').doc(movementId);
}

export function usageMonthRef(context: CompanyContext, monthId: string): DocumentReference {
  return companyCollection(context, 'usageMonths').doc(monthId);
}

/**
 * How the change is priced:
 * - `current`: a manual change or a delivery, at the item's unit cost now;
 * - `remembered`: a correction, at the unit cost its original remembered (its `movementCosts`
 *   document), as the difference of the two rounded costs. `recorded` is the original's usage.
 */
export type UsagePricing =
  | { kind: 'current' }
  | {
      kind: 'remembered';
      originalMovementId: string;
      recorded: { used: number; received: number };
    };

export interface UsageCostInput {
  movementId: string;
  itemId: string;
  unit: string;
  precision: Precision;
  usage: MovementUsage;
  pricing: UsagePricing;
  company: CompanyDoc;
  now: Timestamp;
}

/** Logged when analytics can't be written; never an amount, a name or a quantity. */
const warn = (outcome: string, movementId: string) => {
  logger.warn('usageCosts', { outcome, movementId });
};

interface Priced {
  unitCostMinor: number | null;
  currency: Currency;
  cost: UsageCost | null;
}

async function currentPrice(
  tx: Transaction,
  context: CompanyContext,
  input: UsageCostInput,
): Promise<Priced> {
  const currency = companyCurrency(input.company);
  const snapshot = await tx.get(itemCostRef(context, input.itemId));
  if (!snapshot.exists) return { unitCostMinor: null, currency, cost: null };
  const parsed = itemCostDocSchema.safeParse(snapshot.data());
  if (!parsed.success) {
    warn('item_cost_unreadable', input.movementId);
    return { unitCostMinor: null, currency, cost: null };
  }
  const unitCostMinor = parsed.data.unitCostMinor;
  const cost = usageCost(input.usage, input.precision, unitCostMinor);
  if (cost === null) {
    // Past a safe integer (§17 Q11): unpriced, never a wrong number.
    warn('cost_overflow', input.movementId);
    return { unitCostMinor: null, currency, cost: null };
  }
  return { unitCostMinor, currency, cost };
}

async function rememberedPrice(
  tx: Transaction,
  context: CompanyContext,
  input: UsageCostInput,
  pricing: Extract<UsagePricing, { kind: 'remembered' }>,
): Promise<Priced> {
  const fallback: Priced = {
    unitCostMinor: null,
    currency: companyCurrency(input.company),
    cost: null,
  };
  const snapshot = await tx.get(movementCostRef(context, pricing.originalMovementId));
  // The original predates analytics (until the backfill): its correction counts unpriced.
  if (!snapshot.exists) return fallback;
  const parsed = movementCostDocSchema.safeParse(snapshot.data());
  if (!parsed.success) {
    warn('movement_cost_unreadable', input.movementId);
    return fallback;
  }
  const { unitCostMinor, currency } = parsed.data;
  if (unitCostMinor === null || currency === null) {
    return { ...fallback, currency: currency ?? fallback.currency };
  }
  const add = (a: number, b: number) => addQuantities(a, b, 3);
  const intended = {
    used: add(pricing.recorded.used, input.usage.used),
    received: add(pricing.recorded.received, input.usage.received),
  };
  const cost = correctionCost(pricing.recorded, intended, input.precision, unitCostMinor);
  if (cost === null) {
    warn('cost_overflow', input.movementId);
    return { ...fallback, currency };
  }
  return { unitCostMinor, currency, cost };
}

/**
 * Reads what the change's cost and month need, and returns the writer for them; null when the
 * change adds nothing (a confirming count, the starting quantity, an import, or a correction of
 * a movement that predates usage), or when the month can't be read (logged; the backfill rebuilds
 * months whole). Analytics never refuse a stock change.
 */
export async function prepareUsageCosts(
  tx: Transaction,
  context: CompanyContext,
  input: UsageCostInput,
): Promise<((tx: Transaction) => void) | null> {
  const { usage } = input;
  if (usage.used === 0 && usage.received === 0) return null;

  const priced =
    input.pricing.kind === 'current'
      ? await currentPrice(tx, context, input)
      : await rememberedPrice(tx, context, input, input.pricing);

  const atMs = usage.at.toMillis();
  const timeZone = input.company.timezone;
  const month = usageMonthKey(atMs, timeZone);
  const monthRef = usageMonthRef(context, usageMonthId(input.itemId, month));
  const monthSnapshot = await tx.get(monthRef);
  let existing: UsageMonthFields | null = null;
  if (monthSnapshot.exists) {
    const parsed = usageMonthDocSchema.safeParse(monthSnapshot.data());
    if (!parsed.success) {
      warn('usage_month_unreadable', input.movementId);
      return null;
    }
    // Its `updatedAt` rides along and is replaced by the writer's time below.
    existing = parsed.data;
  }

  const next = nextUsageMonth(existing, {
    itemId: input.itemId,
    month,
    day: usageDayKey(atMs, timeZone),
    unit: input.unit,
    currency: priced.currency,
    used: usage.used,
    received: usage.received,
    cost: priced.cost,
  });
  const costDoc = movementCostDocSchema.parse({
    itemId: input.itemId,
    at: usage.at,
    unitCostMinor: priced.cost === null ? null : priced.unitCostMinor,
    currency: priced.cost === null ? null : priced.currency,
    usedCostMinor: priced.cost?.usedCostMinor ?? 0,
    receivedCostMinor: priced.cost?.receivedCostMinor ?? 0,
  });
  const monthDoc = usageMonthDocSchema.parse({ ...next, updatedAt: input.now });

  return (writeTx) => {
    writeTx.set(movementCostRef(context, input.movementId), costDoc);
    writeTx.set(monthRef, monthDoc);
  };
}
