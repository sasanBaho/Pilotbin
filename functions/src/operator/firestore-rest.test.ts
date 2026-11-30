import {
  itemCountWhere,
  itemListRequestSchema,
  lowStockListSpec,
  itemQuerySpecs,
  type ItemQuerySpec,
} from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  audienceByIdBody,
  audienceListBody,
  audienceSumBody,
  forgedTokens,
  itemCountBody,
  openRequestsBody,
  readQueryResponse,
  recentMovementsBody,
  readSumResponse,
  runQueryBody,
  stringField,
} from './firestore-rest';

/** The items cloud check's REST reads (D-081, runbook §13), without the cloud. */
const spec = (request: Record<string, unknown>): [ItemQuerySpec, ...ItemQuerySpec[]] => {
  const [first, ...rest] = itemQuerySpecs(itemListRequestSchema.parse(request));
  if (first === undefined) throw new Error('no spec');
  return [first, ...rest];
};
const NAME = 'projects/pilotbin-dev/databases/(default)/documents/companies/c/items';

describe('runQueryBody', () => {
  it('writes every filter, order and the page size exactly as the spec says', () => {
    const [low] = spec({ lowStockOnly: true, sort: 'updated' });
    expect(runQueryBody(low)).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'items' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'status' },
                  op: 'EQUAL',
                  value: { stringValue: 'active' },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'lowStock' },
                  op: 'EQUAL',
                  value: { booleanValue: true },
                },
              },
            ],
          },
        },
        orderBy: [
          { field: { fieldPath: 'updatedAt' }, direction: 'DESCENDING' },
          { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
        ],
        limit: 25,
      },
    });
  });

  it('a search range uses >= and < on the key, in ascending key order', () => {
    const sku = spec({ search: 'PR' }).find((s) => s.branch === 'sku');
    if (sku === undefined) throw new Error('no SKU branch');
    const body = runQueryBody(sku) as {
      structuredQuery: { where: { compositeFilter: { filters: unknown[] } }; orderBy: unknown[] };
    };
    expect(body.structuredQuery.where.compositeFilter.filters.slice(1)).toEqual([
      {
        fieldFilter: {
          field: { fieldPath: 'skuLower' },
          op: 'GREATER_THAN_OR_EQUAL',
          value: { stringValue: 'pr' },
        },
      },
      {
        fieldFilter: {
          field: { fieldPath: 'skuLower' },
          op: 'LESS_THAN',
          value: { stringValue: 'pr\u{10FFFF}' },
        },
      },
    ]);
    expect(body.structuredQuery.orderBy).toEqual([
      { field: { fieldPath: 'skuLower' }, direction: 'ASCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
    ]);
  });

  it('a name search is array-contains on the word keys, in name order (D-214)', () => {
    const [name] = spec({ search: 'Ink' });
    const body = runQueryBody(name) as {
      structuredQuery: { where: { compositeFilter: { filters: unknown[] } }; orderBy: unknown[] };
    };
    expect(body.structuredQuery.where.compositeFilter.filters[0]).toEqual({
      fieldFilter: {
        field: { fieldPath: 'nameWords' },
        op: 'ARRAY_CONTAINS',
        value: { stringValue: 'ink' },
      },
    });
    expect(body.structuredQuery.orderBy).toEqual([
      { field: { fieldPath: 'nameLower' }, direction: 'ASCENDING' },
      { field: { fieldPath: '__name__' }, direction: 'ASCENDING' },
    ]);
  });
});

describe('readQueryResponse', () => {
  it('returns the documents in order, by ID and name, skipping the read-time-only parts', () => {
    expect(
      readQueryResponse(200, [
        { document: { name: `${NAME}/b1`, fields: { name: { stringValue: 'Beta' } } } },
        { document: { name: `${NAME}/a1`, fields: { name: { stringValue: 'Alpha' } } } },
        { readTime: '2026-10-22T00:00:00Z' },
      ]),
    ).toEqual({
      kind: 'ok',
      docs: [
        { id: 'b1', name: 'Beta' },
        { id: 'a1', name: 'Alpha' },
      ],
    });
    expect(readQueryResponse(200, [{ readTime: 'x' }])).toEqual({ kind: 'ok', docs: [] });
  });

  const precondition = (message: string) => ({
    error: { code: 400, status: 'FAILED_PRECONDITION', message },
  });

  it.each([
    [
      'a building index',
      'The query requires an index. That index is currently building and cannot be used yet. See its status here: https://console.firebase.google.com/x',
      'index-building',
    ],
    [
      'a missing index',
      'The query requires an index. You can create it here: https://console.firebase.google.com/x',
      'index-missing',
    ],
  ])('tells %s apart, as an object or inside the stream', (_l, message, kind) => {
    expect(readQueryResponse(400, precondition(message))).toEqual({ kind });
    expect(readQueryResponse(400, [precondition(message)])).toEqual({ kind });
    expect(readQueryResponse(200, [precondition(message)])).toEqual({ kind });
  });

  it('anything else is a refusal with the HTTP status, never the message', () => {
    expect(
      readQueryResponse(403, {
        error: { status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions.' },
      }),
    ).toEqual({ kind: 'refused', status: 403 });
    expect(
      readQueryResponse(400, {
        error: { status: 'FAILED_PRECONDITION', message: 'Too much contention' },
      }),
    ).toEqual({ kind: 'refused', status: 400 });
    expect(
      readQueryResponse(400, {
        error: { status: 'INVALID_ARGUMENT', message: 'requires an index' },
      }),
    ).toEqual({ kind: 'refused', status: 400 });
    expect(readQueryResponse(500, {})).toEqual({ kind: 'refused', status: 500 });
  });
});

describe('the audience reads (D-111)', () => {
  const where = (body: Record<string, unknown>) =>
    JSON.stringify((body['structuredQuery'] as Record<string, unknown>)['where']);

  it("a member's open list: their key, open, newest first, 25", () => {
    const body = audienceListBody('everyone');
    expect(body).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'confirmRequests' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'audienceKeys' },
                  op: 'ARRAY_CONTAINS',
                  value: { stringValue: 'everyone' },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'status' },
                  op: 'EQUAL',
                  value: { stringValue: 'open' },
                },
              },
            ],
          },
        },
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 25,
      },
    });
  });

  it('the banner sums remaining over the same filters; the item page filters on the stored ID', () => {
    const sum = audienceSumBody('uidB') as {
      structuredAggregationQuery: {
        structuredQuery: Record<string, unknown>;
        aggregations: unknown;
      };
    };
    expect(JSON.stringify(sum.structuredAggregationQuery.structuredQuery['where'])).toBe(
      where(audienceListBody('uidB')),
    );
    expect(sum.structuredAggregationQuery.aggregations).toEqual([
      { alias: 'remaining', sum: { field: { fieldPath: 'remaining' } } },
    ]);
    const byId = where(audienceByIdBody('uidB', 'reqAAAAAAAAAAAAAAAA1'));
    expect(byId).toContain('"fieldPath":"confirmRequestId"');
    expect(byId).toContain('"stringValue":"reqAAAAAAAAAAAAAAAA1"');
    expect(byId).not.toContain('__name__');
  });

  it('reads a sum, an index still building or missing, and a refusal', () => {
    expect(
      readSumResponse(200, [{ result: { aggregateFields: { remaining: { integerValue: '3' } } } }]),
    ).toEqual({
      kind: 'sum',
      value: 3,
    });
    expect(
      readSumResponse(400, [
        { error: { status: 'FAILED_PRECONDITION', message: 'The query requires an index.' } },
      ]),
    ).toEqual({ kind: 'index-missing' });
    expect(readSumResponse(403, [{ error: { status: 'PERMISSION_DENIED' } }])).toEqual({
      kind: 'refused',
      status: 403,
    });
    expect(readSumResponse(200, [{}])).toEqual({ kind: 'refused', status: 200 });
  });
});

describe('the dashboard (D-116)', () => {
  it('out of stock: quantity at or below an integer 0, in quantity order', () => {
    const [out] = spec({ outOfStockOnly: true });
    const body = JSON.stringify(runQueryBody(out));
    expect(body).toContain(
      '{"fieldFilter":{"field":{"fieldPath":"quantity"},"op":"LESS_THAN_OR_EQUAL","value":{"integerValue":"0"}}}',
    );
    expect(body).toContain('"orderBy":[{"field":{"fieldPath":"quantity"},"direction":"ASCENDING"}');
  });

  it('a count is count() over the items with the list filter, and nothing else', () => {
    expect(itemCountBody(itemCountWhere('low'))).toEqual({
      structuredAggregationQuery: {
        structuredQuery: {
          from: [{ collectionId: 'items' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                {
                  fieldFilter: {
                    field: { fieldPath: 'status' },
                    op: 'EQUAL',
                    value: { stringValue: 'active' },
                  },
                },
                {
                  fieldFilter: {
                    field: { fieldPath: 'lowStock' },
                    op: 'EQUAL',
                    value: { booleanValue: true },
                  },
                },
                // Still in stock (D-121): an out-of-stock item counts only as out.
                {
                  fieldFilter: {
                    field: { fieldPath: 'quantity' },
                    op: 'GREATER_THAN',
                    value: { integerValue: '0' },
                  },
                },
              ],
            },
          },
        },
        aggregations: [{ alias: 'count', count: {} }],
      },
    });
    expect(
      readSumResponse(
        200,
        [{ result: { aggregateFields: { count: { integerValue: '12' } } } }],
        'count',
      ),
    ).toEqual({ kind: 'sum', value: 12 });
  });

  it('the open requests: open, newest first, at most 100', () => {
    expect(openRequestsBody()).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'confirmRequests' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'status' },
            op: 'EQUAL',
            value: { stringValue: 'open' },
          },
        },
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 100,
      },
    });
  });
});

describe('the dashboard lists (D-117)', () => {
  it('the low-stock list: low and active, lowest first, 10', () => {
    const body = runQueryBody(lowStockListSpec()) as {
      structuredQuery: { limit: number; orderBy: unknown[] };
    };
    expect(body.structuredQuery.limit).toBe(10);
    expect(JSON.stringify(body)).toContain('"fieldPath":"lowStock"');
    expect(body.structuredQuery.orderBy[0]).toEqual({
      field: { fieldPath: 'quantity' },
      direction: 'ASCENDING',
    });
  });

  it('recent activity: no filter, newest first, 10', () => {
    expect(recentMovementsBody()).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'stockMovements' }],
        orderBy: [
          { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
          { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
        ],
        limit: 10,
      },
    });
  });
});

describe('stringField', () => {
  it('reads a string value, and nothing else', () => {
    expect(stringField({ name: { stringValue: 'Alpha' } }, 'name')).toBe('Alpha');
    expect(stringField({ name: { integerValue: '3' } }, 'name')).toBe('');
    expect(stringField(undefined, 'name')).toBe('');
  });
});

describe('forgedTokens', () => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const real = `${part({ alg: 'RS256', kid: 'k' })}.${part({ sub: 'me', user_id: 'me', email_verified: true })}.SIGNATURE`;
  const decode = (token: string, i: number) =>
    JSON.parse(Buffer.from(token.split('.')[i] ?? '', 'base64url').toString('utf8')) as unknown;

  it('claims the other uid, keeping the rest of the payload', () => {
    const { resigned, unsigned } = forgedTokens(real, 'victim');
    for (const token of [resigned, unsigned]) {
      expect(decode(token, 1)).toEqual({ sub: 'victim', user_id: 'victim', email_verified: true });
    }
  });

  it('one keeps the real header and signature; the other is unsigned', () => {
    const { resigned, unsigned } = forgedTokens(real, 'victim');
    expect(resigned.split('.')[0]).toBe(real.split('.')[0]);
    expect(resigned.split('.')[2]).toBe('SIGNATURE');
    expect(decode(unsigned, 0)).toEqual({ alg: 'none', typ: 'JWT' });
    expect(unsigned.endsWith('.')).toBe(true);
  });
});
