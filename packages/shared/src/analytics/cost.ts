import { roundToPrecision, type Precision } from '../quantity/precision';

/**
 * The cost of stock used and received (D-136 Part B, D-195): integer minor units (cents), never
 * floats. A quantity with up to 3 decimals times a unit cost of up to 100,000,000 minor units can
 * pass 2^53, so the product is taken in BigInt and rounded once, half away from zero. A result
 * beyond Number.MAX_SAFE_INTEGER is "unpriced" (null), never a wrong number (§17 Q11).
 */
const SCALE: Record<Precision, bigint> = { 0: 1n, 1: 10n, 2: 100n, 3: 1000n };
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** `quantity` (at most `precision` decimals) × `unitCostMinor`, in minor units, or null. */
export function quantityCostMinor(
  quantity: number,
  precision: Precision,
  unitCostMinor: number,
): number | null {
  if (!Number.isInteger(unitCostMinor) || unitCostMinor < 0) {
    throw new RangeError('unitCostMinor must be a non-negative integer');
  }
  const steps = BigInt(
    Math.round(roundToPrecision(quantity, precision) * Number(SCALE[precision])),
  );
  const product = steps * BigInt(unitCostMinor);
  const divisor = SCALE[precision];
  const magnitude = product < 0n ? -product : product;
  // Half away from zero: (|p| * 2 + d) / (2d), then the sign back.
  const rounded = (magnitude * 2n + divisor) / (2n * divisor);
  if (rounded > MAX_SAFE) return null;
  const value = Number(rounded);
  // Never −0: a tiny negative that rounds away is plain 0.
  return product < 0n && value !== 0 ? -value : value;
}

/** What a movement's usage cost: used and received, each priced; null when either overflows. */
export interface UsageCost {
  usedCostMinor: number;
  receivedCostMinor: number;
}

export function usageCost(
  usage: { used: number; received: number },
  precision: Precision,
  unitCostMinor: number,
): UsageCost | null {
  const used = quantityCostMinor(usage.used, precision, unitCostMinor);
  const received = quantityCostMinor(usage.received, precision, unitCostMinor);
  return used === null || received === null
    ? null
    : { usedCostMinor: used, receivedCostMinor: received };
}

/**
 * A correction's cost (B6): the corrected movement's amounts as they should have been, priced at
 * that movement's remembered unit cost, minus as they were priced then. Taking the difference of
 * two rounded costs (not the cost of the difference) keeps the month's total exactly what the
 * corrected movement would have added.
 */
export function correctionCost(
  recorded: { used: number; received: number },
  intended: { used: number; received: number },
  precision: Precision,
  unitCostMinor: number,
): UsageCost | null {
  const before = usageCost(recorded, precision, unitCostMinor);
  const after = usageCost(intended, precision, unitCostMinor);
  if (before === null || after === null) return null;
  return {
    usedCostMinor: after.usedCostMinor - before.usedCostMinor,
    receivedCostMinor: after.receivedCostMinor - before.receivedCostMinor,
  };
}
