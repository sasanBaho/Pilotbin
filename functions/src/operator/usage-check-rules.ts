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
    // None of these items answered a request (D-109): a non-zero total means something else wrote
    // them. The counted line checks an answer.
    const counted = Math.abs(sums.countedLower) + Math.abs(sums.countedHigher);
    if (counted !== 0) return { count: 'counted', value: counted };
  }
  return true;
}

/**
 * cloud-check-items' counted-usage line (D-109): an ordinary change of +10, then an answer to a
 * confirm request counting 7. As the employee, Usage must show Received 10 and Used 3 (the
 * answer's difference inside Used, not on top of it), of which 3 counted lower and none higher.
 */
export interface CountedUsageFlow {
  /** The two stock changes and the send, in order: each must have gone through. */
  responses: Array<{ status: number }>;
  /** The answer's movement records `confirm` with the request's ID. */
  answered: boolean;
  outcome: AggregationOutcome;
  expected: { used: number; received: number; countedLower: number; countedHigher: number };
}

export type CountedUsageVerdict = UsageVerdict | { label: 'not-answered' } | { response: number };

export function countedUsageVerdict(flow: CountedUsageFlow): CountedUsageVerdict {
  const failed = flow.responses.findIndex((r) => r.status !== 200);
  if (failed !== -1) return { response: failed };
  if (!flow.answered) return { label: 'not-answered' };
  const { outcome, expected } = flow;
  if (outcome.kind === 'index-building' || outcome.kind === 'index-missing') {
    return { label: outcome.kind };
  }
  if (outcome.kind === 'refused') return { httpStatus: outcome.status };
  const { sums } = outcome;
  if (sums.used !== expected.used) return { count: 'used', value: sums.used };
  if (sums.received !== expected.received) return { count: 'received', value: sums.received };
  if (sums.countedLower !== expected.countedLower) {
    return { count: 'counted', value: sums.countedLower };
  }
  if (sums.countedHigher !== expected.countedHigher) {
    return { count: 'counted', value: sums.countedHigher };
  }
  return true;
}
