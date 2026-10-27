import { describe, expect, it } from 'vitest';

import { readAggregationResponse, usageAggregationBody } from './firestore-rest';
import {
  countedUsageVerdict,
  usageVerdict,
  type CountedUsageFlow,
  type UsageExpectation,
} from './usage-check-rules';

/** cloud-check-items' usage line (D-101). */
const ok = (used: number, received: number, countedLower = 0, countedHigher = 0) =>
  ({ kind: 'ok', sums: { used, received, countedLower, countedHigher } }) as const;
const run = (outcome: UsageExpectation['outcome'], used = 12, received = 0) => ({
  outcome,
  used,
  received,
});

describe('usageVerdict', () => {
  it('passes when every item’s sums are exactly what the check did', () => {
    expect(usageVerdict([run(ok(12, 0)), run(ok(3, 0), 3, 0)])).toBe(true);
  });

  it.each([
    [[run({ kind: 'index-building' })], { label: 'index-building' }],
    [[run({ kind: 'index-missing' })], { label: 'index-missing' }],
    [[run({ kind: 'refused', status: 403 })], { httpStatus: 403 }],
    [[run(ok(11, 0))], { count: 'used', value: 11 }],
    [[run(ok(12, 1))], { count: 'received', value: 1 }],
    [[run(ok(12, 0, 1))], { count: 'counted', value: 1 }],
    [[run(ok(12, 0, 0, 2))], { count: 'counted', value: 2 }],
    [[run(ok(12, 0)), run(ok(5, 0), 3, 0)], { count: 'used', value: 5 }],
  ] as const)('%j fails as %j', (runs, verdict) => {
    expect(usageVerdict(runs)).toEqual(verdict);
  });
});

describe('the REST aggregation', () => {
  it('asks for all four sums, on the item and the period', () => {
    const body = usageAggregationBody('itemAAAAAAAAAAAAAAA1', 0, Date.UTC(2027, 0, 1));
    expect(body.structuredAggregationQuery.aggregations.map((a) => a.sum.field.fieldPath)).toEqual([
      'usage.used',
      'usage.received',
      'usage.countedLower',
      'usage.countedHigher',
    ]);
    expect(
      body.structuredAggregationQuery.structuredQuery.where.compositeFilter.filters.map(
        (f) => f.fieldFilter.field.fieldPath,
      ),
    ).toEqual(['itemId', 'usage.at', 'usage.at']);
  });

  it('reads the sums, integers or doubles, and names a missing index', () => {
    expect(
      readAggregationResponse(200, [
        {
          result: {
            aggregateFields: {
              used: { integerValue: '12' },
              received: { doubleValue: 2.5 },
              countedLower: { integerValue: '0' },
              countedHigher: { integerValue: '0' },
            },
          },
        },
      ]),
    ).toEqual({ kind: 'ok', sums: { used: 12, received: 2.5, countedLower: 0, countedHigher: 0 } });
    expect(
      readAggregationResponse(400, [
        { error: { status: 'FAILED_PRECONDITION', message: 'The query requires an index.' } },
      ]),
    ).toEqual({ kind: 'index-missing' });
    expect(readAggregationResponse(403, [{ error: { status: 'PERMISSION_DENIED' } }])).toEqual({
      kind: 'refused',
      status: 403,
    });
  });
});

/** cloud-check-items' counted-usage line (D-109). */
describe('countedUsageVerdict', () => {
  const PASSING: CountedUsageFlow = {
    responses: [{ status: 200 }, { status: 200 }, { status: 200 }],
    answered: true,
    outcome: ok(3, 10, 3, 0),
    expected: { used: 3, received: 10, countedLower: 3, countedHigher: 0 },
  };

  it('passes when Used holds the answer, the counted part matches, and nothing is added on top', () => {
    expect(countedUsageVerdict(PASSING)).toBe(true);
  });

  it.each<[Partial<CountedUsageFlow>, unknown]>([
    [{ responses: [{ status: 200 }, { status: 400 }, { status: 200 }] }, { response: 1 }],
    [{ answered: false }, { label: 'not-answered' }],
    [{ outcome: { kind: 'index-missing' } }, { label: 'index-missing' }],
    [{ outcome: { kind: 'refused', status: 403 } }, { httpStatus: 403 }],
    // The answer's difference added on top of Used, not inside it.
    [{ outcome: ok(6, 10, 3, 0) }, { count: 'used', value: 6 }],
    [{ outcome: ok(3, 13, 3, 0) }, { count: 'received', value: 13 }],
    // Counted not recorded, or on the wrong side.
    [{ outcome: ok(3, 10, 0, 0) }, { count: 'counted', value: 0 }],
    [{ outcome: ok(3, 10, 0, 3) }, { count: 'counted', value: 0 }],
    [{ outcome: ok(3, 10, 3, 3) }, { count: 'counted', value: 3 }],
  ])('fails %#', (part, verdict) => {
    expect(countedUsageVerdict({ ...PASSING, ...part })).toEqual(verdict);
  });
});
