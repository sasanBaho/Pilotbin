import { ALL_HISTORY, historyPlan } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { historyQueryBody, type QueryOutcome } from './firestore-rest';
import { historyVerdict, type HistoryRun } from './history-check-rules';

/** cloud-check-items' History line (D-100). */
const ok: QueryOutcome = { kind: 'ok', docs: [] };
const refused = (status: number): QueryOutcome => ({ kind: 'refused', status });
const PASSING: HistoryRun[] = [
  { asEmployee: false, source: 'audit', outcome: ok },
  { asEmployee: false, source: 'movements', outcome: ok },
  { asEmployee: true, source: 'movements', outcome: ok },
  { asEmployee: true, source: 'audit', outcome: refused(403) },
];
const replace = (i: number, outcome: QueryOutcome) =>
  PASSING.map((run, j) => (j === i ? { ...run, outcome } : run));

describe('historyVerdict', () => {
  it('passes: the manager and the employee run what they may; the employee is refused the audit log', () => {
    expect(historyVerdict(PASSING)).toBe(true);
  });

  it.each([
    [replace(0, { kind: 'index-building' }), { label: 'index-building' }],
    [replace(2, { kind: 'index-missing' }), { label: 'index-missing' }],
    [replace(3, ok), { label: 'reads-allowed' }],
    [replace(3, refused(401)), { httpStatus: 401 }],
    [replace(0, refused(403)), { httpStatus: 403 }],
    [replace(2, refused(403)), { httpStatus: 403 }],
  ] as const)('fails: %j', (runs, verdict) => {
    expect(historyVerdict(runs)).toEqual(verdict);
  });
});

describe('historyQueryBody', () => {
  it('is the app’s query: filters, newest first with the ID breaking ties, 25', () => {
    const [plan] = historyPlan('itemAAAAAAAAAAAAAAA1', false, {
      ...ALL_HISTORY,
      chip: 'stock',
      mine: 'bob',
      range: { from: Date.UTC(2026, 9, 1), to: Date.UTC(2026, 9, 2) },
    });
    if (plan === undefined) throw new Error('no plan');
    expect(historyQueryBody(plan)).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'stockMovements' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'itemId' },
                  op: 'EQUAL',
                  value: { stringValue: 'itemAAAAAAAAAAAAAAA1' },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'source.type' },
                  op: 'IN',
                  value: {
                    arrayValue: {
                      values: ['manual', 'delivery', 'import', 'initial'].map((v) => ({
                        stringValue: v,
                      })),
                    },
                  },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'performedBy' },
                  op: 'EQUAL',
                  value: { stringValue: 'bob' },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'createdAt' },
                  op: 'GREATER_THAN_OR_EQUAL',
                  value: { timestampValue: '2026-10-01T00:00:00.000Z' },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'createdAt' },
                  op: 'LESS_THAN',
                  value: { timestampValue: '2026-10-02T00:00:00.000Z' },
                },
              },
            ],
          },
        },
        orderBy: [
          { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
          { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
        ],
        limit: 25,
      },
    });
  });
});
