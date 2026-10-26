import { z } from 'zod';

import { addQuantities, MAX_QUANTITY, type Precision } from '../quantity/precision';
import { zonedDayKey, zonedMonthStart } from '../time/zoned';
import { timestampSchema } from '../schemas/common';

/**
 * An item's usage (D-101): what each stock movement adds to "Used" (decreases) and "Received"
 * (increases), stored on the movement when it is created, so the item page sums them with one
 * aggregation per period on one composite index:
 * (itemId ↑, usage.at ↑, usage.countedHigher, usage.countedLower, usage.received, usage.used).
 *
 * A composite index holds only documents that have every one of its fields, so every new
 * movement stores all four amounts, with explicit zeros. `countedLower` and `countedHigher` are
 * always 0 for now (owner, option 1): every Update is sent as a count (D-087), so nothing yet says
 * a person counted; D-093's confirm answers can fill them later without a new index or a gap.
 *
 * - **at:** when the amounts count: the movement's own time, or for a correction, the corrected
 *   movement's (owner: a correction counts in the corrected movement's period).
 * - **Manual changes and deliveries:** a decrease is Used, an increase Received.
 * - **The starting quantity and imports:** neither (owner).
 * - **A correction:** the difference it makes to its original's amounts, which can be negative
 *   (corrected from "used 5" to "used 3": Used −2) and can move between the two (from "used 5" to
 *   "added 1": Used −5, Received +1). A correction of a movement written before usage was stored
 *   (it has no amounts) adds nothing: counting it alone would push a month below zero.
 */
const amount = z
  .number()
  .refine((value) => Number.isFinite(value) && Math.abs(value) <= MAX_QUANTITY, {
    error: 'Expected an amount.',
  });

export const movementUsageSchema = z.strictObject({
  at: timestampSchema,
  used: amount,
  received: amount,
  countedLower: amount,
  countedHigher: amount,
});
export type MovementUsage = z.infer<typeof movementUsageSchema>;

type At = MovementUsage['at'];

interface UsageSource {
  delta: number;
  source: { type: 'manual' | 'delivery' | 'import' | 'initial' | 'correction' };
}

const zero = (at: At): MovementUsage => ({
  at,
  used: 0,
  received: 0,
  countedLower: 0,
  countedHigher: 0,
});

/** Used and Received for a change of `delta`, as a person or a delivery made it. */
function split(delta: number, at: At): MovementUsage {
  return {
    ...zero(at),
    used: delta < 0 ? -delta : 0,
    received: delta > 0 ? delta : 0,
  };
}

/** What a new movement that isn't a correction adds to usage, counted at `at` (its time). */
export function usageOf(movement: UsageSource, at: At): MovementUsage {
  const type = movement.source.type;
  return type === 'manual' || type === 'delivery' ? split(movement.delta, at) : zero(at);
}

/**
 * What a correction adds to usage: its original's amounts as they should have been, minus as
 * they were. `intendedDelta` is what the original should have been (D-091); the result counts in
 * the original's period.
 */
export function correctionUsageOf(
  original: UsageSource & { usage?: MovementUsage | undefined },
  intendedDelta: number,
  precision: Precision,
): MovementUsage | null {
  const recorded = original.usage;
  if (recorded === undefined) return null;
  const should = usageOf({ delta: intendedDelta, source: original.source }, recorded.at);
  const less = (a: number, b: number) => addQuantities(a, -b, precision);
  return {
    at: recorded.at,
    used: less(should.used, recorded.used),
    received: less(should.received, recorded.received),
    countedLower: 0,
    countedHigher: 0,
  };
}

/** A correction of a movement that has no usage: zeros, at the correction's own time. */
export const noUsage = zero;

export type UsagePeriod = 'thisMonth' | 'lastMonth' | 'thisYear';

/**
 * The Usage card's three periods in the company's time zone, as instants: from (inclusive) to
 * (exclusive). In January, last month is December of the year before.
 */
export function usagePeriods(
  now: number,
  timeZone: string,
): Record<UsagePeriod, { from: number; to: number }> {
  const [year = 0, month = 1] = zonedDayKey(now, timeZone).split('-').map(Number);
  return {
    thisMonth: {
      from: zonedMonthStart(year, month, timeZone),
      to: zonedMonthStart(year, month + 1, timeZone),
    },
    lastMonth: {
      from: zonedMonthStart(year, month - 1, timeZone),
      to: zonedMonthStart(year, month, timeZone),
    },
    thisYear: {
      from: zonedMonthStart(year, 1, timeZone),
      to: zonedMonthStart(year + 1, 1, timeZone),
    },
  };
}
