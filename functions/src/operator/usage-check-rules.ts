import type { AggregationOutcome } from './firestore-rest';

/**
 * cloud-check-items' usage line (D-101), as a pure verdict: the Usage card's aggregation, under
 * the real index, as the employee, must give exactly what the check itself did on its items.
 */
export interface UsageExpectation {
  outcome: AggregationOutcome;
  used: number;
  received: number;
}

export type UsageVerdict =
  | true
  | { label: 'index-building' | 'index-missing' }
  | { count: 'used' | 'received' | 'counted'; value: number }
  | { httpStatus: number };

export function usageVerdict(runs: readonly UsageExpectation[]): UsageVerdict {
  for (const { outcome, used, received } of runs) {
    if (outcome.kind === 'index-building' || outcome.kind === 'index-missing') {
      return { label: outcome.kind };
    }
    if (outcome.kind === 'refused') return { httpStatus: outcome.status };
    const { sums } = outcome;
    if (sums.used !== used) return { count: 'used', value: sums.used };
    if (sums.received !== received) return { count: 'received', value: sums.received };
    // Always 0 for now (owner, D-101): a non-zero total means something wrote them.
    const counted = Math.abs(sums.countedLower) + Math.abs(sums.countedHigher);
    if (counted !== 0) return { count: 'counted', value: counted };
  }
  return true;
}
