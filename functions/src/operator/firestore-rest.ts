import {
  CONFIRM_REQUEST_MAX_OPEN,
  RECENT_MOVEMENTS_SIZE,
  type ItemQuerySpec,
  type SourcePlan,
  type WhereClause,
} from '@pilotbin/shared';

/**
 * The client side of the items cloud check (D-081): Firestore reads as a signed-in member would
 * make them, over the REST API, so the real rules, App Check and composite indexes decide. Pure
 * functions only; the check does the requests.
 */

const OPS = {
  '==': 'EQUAL',
  '>': 'GREATER_THAN',
  '>=': 'GREATER_THAN_OR_EQUAL',
  '<': 'LESS_THAN',
  '<=': 'LESS_THAN_OR_EQUAL',
  'array-contains': 'ARRAY_CONTAINS',
} as const;

function value(v: string | boolean | number): Record<string, string | boolean | number> {
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  return { stringValue: v };
}

function itemsWhere(where: readonly WhereClause[]) {
  return {
    compositeFilter: {
      op: 'AND',
      filters: where.map((w) => ({
        fieldFilter: { field: { fieldPath: w.field }, op: OPS[w.op], value: value(w.value) },
      })),
    },
  };
}

/** A list spec (packages/shared item-list.ts) as a REST `runQuery` body on `items`. */
export function runQueryBody(spec: ItemQuerySpec): Record<string, unknown> {
  return {
    structuredQuery: {
      from: [{ collectionId: 'items' }],
      where: itemsWhere(spec.where),
      orderBy: spec.orderBy.map((o) => ({
        field: { fieldPath: o.field },
        direction: o.direction === 'asc' ? 'ASCENDING' : 'DESCENDING',
      })),
      limit: spec.limit,
    },
  };
}

const HISTORY_OPS = {
  '==': 'EQUAL',
  in: 'IN',
  '>=': 'GREATER_THAN_OR_EQUAL',
  '<': 'LESS_THAN',
} as const;

function historyValue(v: string | readonly string[] | number): Record<string, unknown> {
  if (typeof v === 'number') return { timestampValue: new Date(v).toISOString() };
  if (typeof v === 'string') return { stringValue: v };
  return { arrayValue: { values: v.map((s) => ({ stringValue: s })) } };
}

/**
 * A History filter plan (D-100) as a REST `runQuery` body: the app's own query, newest first
 * with the document ID breaking ties, one page of 25.
 */
export function historyQueryBody(plan: SourcePlan): Record<string, unknown> {
  return {
    structuredQuery: {
      from: [{ collectionId: plan.source === 'audit' ? 'auditLog' : 'stockMovements' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: plan.filters.map(([field, op, v]) => ({
            fieldFilter: {
              field: { fieldPath: field },
              op: HISTORY_OPS[op],
              value: historyValue(v),
            },
          })),
        },
      },
      orderBy: [
        { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
      ],
      limit: 25,
    },
  };
}

/** The four usage sums (D-101), always together: the index holds exactly that set. */
const USAGE_FIELDS = ['used', 'received', 'countedLower', 'countedHigher'] as const;

/** The Usage card's aggregation as a REST `runAggregationQuery` body (D-101). */
export function usageAggregationBody(itemId: string, from: number, to: number) {
  const at = (op: string, ms: number) => ({
    fieldFilter: {
      field: { fieldPath: 'usage.at' },
      op,
      value: { timestampValue: new Date(ms).toISOString() },
    },
  });
  return {
    structuredAggregationQuery: {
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
                  value: { stringValue: itemId },
                },
              },
              at('GREATER_THAN_OR_EQUAL', from),
              at('LESS_THAN', to),
            ],
          },
        },
      },
      aggregations: USAGE_FIELDS.map((field) => ({
        alias: field,
        sum: { field: { fieldPath: `usage.${field}` } },
      })),
    },
  };
}

/** A dashboard count (D-116): `count()` over the items with a list's filter (itemCountWhere). */
export function itemCountBody(where: readonly WhereClause[]): Record<string, unknown> {
  return {
    structuredAggregationQuery: {
      structuredQuery: { from: [{ collectionId: 'items' }], where: itemsWhere(where) },
      aggregations: [{ alias: 'count', count: {} }],
    },
  };
}

/**
 * The dashboard's open requests (managers, D-116): every open one, newest first, at most 100
 * (the open cap), on the Requests list's index (status, createdAt desc).
 */
export function openRequestsBody(): Record<string, unknown> {
  return {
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
      limit: CONFIRM_REQUEST_MAX_OPEN,
    },
  };
}

/**
 * The dashboard's recent activity (D-117): the company's latest movements, newest first
 * (`createdAt`'s automatic index, `__name__` breaking ties), at most 10.
 */
export function recentMovementsBody(): Record<string, unknown> {
  return {
    structuredQuery: {
      from: [{ collectionId: 'stockMovements' }],
      orderBy: [
        { field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' },
        { field: { fieldPath: '__name__' }, direction: 'DESCENDING' },
      ],
      limit: RECENT_MOVEMENTS_SIZE,
    },
  };
}

/**
 * A member's open confirm requests for one audience key (D-111), as the app asks: the key, open,
 * newest first, one page of 25 (the index `audienceKeys CONTAINS, status, createdAt desc`).
 */
export function audienceListBody(key: string): Record<string, unknown> {
  return {
    structuredQuery: {
      from: [{ collectionId: 'confirmRequests' }],
      where: audienceWhere(key, ['status', 'open']),
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: 25,
    },
  };
}

/** The banner (D-111): the sum of `remaining` over a member's open requests for one key. */
export function audienceSumBody(key: string): Record<string, unknown> {
  return {
    structuredAggregationQuery: {
      structuredQuery: {
        from: [{ collectionId: 'confirmRequests' }],
        where: audienceWhere(key, ['status', 'open']),
      },
      aggregations: [{ alias: 'remaining', sum: { field: { fieldPath: 'remaining' } } }],
    },
  };
}

/** The item page (D-111): its request by the stored `confirmRequestId`, for one key. */
export function audienceByIdBody(key: string, confirmRequestId: string): Record<string, unknown> {
  return {
    structuredQuery: {
      from: [{ collectionId: 'confirmRequests' }],
      where: audienceWhere(key, ['confirmRequestId', confirmRequestId]),
    },
  };
}

function audienceWhere(key: string, [field, equals]: [string, string]) {
  return {
    compositeFilter: {
      op: 'AND',
      filters: [
        {
          fieldFilter: {
            field: { fieldPath: 'audienceKeys' },
            op: 'ARRAY_CONTAINS',
            value: { stringValue: key },
          },
        },
        {
          fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: equals } },
        },
      ],
    },
  };
}

/**
 * Reads a one-value `runAggregationQuery` response (the banner's `remaining` sum, or a
 * dashboard `count`), or why there is none.
 */
export function readSumResponse(
  status: number,
  body: unknown,
  alias: 'remaining' | 'count' = 'remaining',
):
  | { kind: 'sum'; value: number }
  | { kind: 'index-building' }
  | { kind: 'index-missing' }
  | { kind: 'refused'; status: number } {
  const asQuery = readQueryResponse(status, body);
  if (asQuery.kind !== 'ok') return asQuery;
  const parts: unknown[] = Array.isArray(body) ? body : [body];
  const field = parts
    .map(
      (p) =>
        (p as { result?: { aggregateFields?: Record<string, Record<string, unknown>> } } | null)
          ?.result?.aggregateFields?.[alias],
    )
    .find((f) => f !== undefined);
  if (field === undefined) return { kind: 'refused', status };
  return { kind: 'sum', value: Number(field['integerValue'] ?? field['doubleValue'] ?? 0) };
}

export type AggregationOutcome =
  | { kind: 'ok'; sums: Record<(typeof USAGE_FIELDS)[number], number> }
  | { kind: 'index-building' }
  | { kind: 'index-missing' }
  | { kind: 'refused'; status: number };

/** Reads a `runAggregationQuery` response: the four sums, or why there are none. */
export function readAggregationResponse(status: number, body: unknown): AggregationOutcome {
  const asQuery = readQueryResponse(status, body);
  if (asQuery.kind !== 'ok') return asQuery;
  const parts: unknown[] = Array.isArray(body) ? body : [body];
  const fields = parts
    .map(
      (p) =>
        (p as { result?: { aggregateFields?: Record<string, Record<string, unknown>> } } | null)
          ?.result?.aggregateFields,
    )
    .find((f) => f !== undefined);
  if (fields === undefined) return { kind: 'refused', status };
  const number = (v: Record<string, unknown> | undefined) =>
    Number(v?.['integerValue'] ?? v?.['doubleValue'] ?? 0);
  const sums = Object.fromEntries(USAGE_FIELDS.map((f) => [f, number(fields[f])])) as Record<
    (typeof USAGE_FIELDS)[number],
    number
  >;
  return { kind: 'ok', sums };
}

export type QueryOutcome =
  | { kind: 'ok'; docs: Array<{ id: string; name: string }> }
  | { kind: 'index-building' }
  | { kind: 'index-missing' }
  | { kind: 'refused'; status: number };

interface RestError {
  status?: unknown;
  message?: unknown;
}

/**
 * Reads a `runQuery` response. An index that is still building and one that doesn't exist are
 * both FAILED_PRECONDITION; only the message tells them apart, and it is never printed.
 */
export function readQueryResponse(status: number, body: unknown): QueryOutcome {
  const parts: unknown[] = Array.isArray(body) ? body : [body];
  const error = parts
    .map((p) => (p as { error?: RestError } | null)?.error)
    .find((e) => e !== undefined);
  if (status !== 200 || error !== undefined) {
    const message = typeof error?.message === 'string' ? error.message : '';
    if (error?.status === 'FAILED_PRECONDITION' && /requires an index/i.test(message)) {
      return /currently building/i.test(message)
        ? { kind: 'index-building' }
        : { kind: 'index-missing' };
    }
    return { kind: 'refused', status };
  }
  const docs: Array<{ id: string; name: string }> = [];
  for (const part of parts) {
    const doc = (part as { document?: { name?: unknown; fields?: Record<string, unknown> } })
      .document;
    if (doc === undefined || typeof doc.name !== 'string') continue;
    docs.push({ id: doc.name.split('/').at(-1) ?? '', name: stringField(doc.fields, 'name') });
  }
  return { kind: 'ok', docs };
}

/** A string field of a REST document, or '' when it isn't one. */
export function stringField(fields: Record<string, unknown> | undefined, key: string): string {
  const v = (fields?.[key] as { stringValue?: unknown } | undefined)?.stringValue;
  return typeof v === 'string' ? v : '';
}

const base64url = (text: string) => Buffer.from(text).toString('base64url');

/**
 * Two forged ID tokens claiming `uid` (runbook §4 check 1): the real token's payload rewritten
 * with the original signature kept, and the same payload unsigned (`alg: none`, as the Auth
 * emulator issues). Neither may be accepted.
 */
export function forgedTokens(
  realToken: string,
  uid: string,
): { resigned: string; unsigned: string } {
  const [header = '', payload = '', signature = ''] = realToken.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
  const forged = base64url(JSON.stringify({ ...claims, sub: uid, user_id: uid }));
  return {
    resigned: `${header}.${forged}.${signature}`,
    unsigned: `${base64url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${forged}.`,
  };
}

const statusIs = (status: string) => ({
  fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: status } },
});

/**
 * Restock's three tabs (D-125), as a member runs them: Reported newest first, On order soonest
 * first, Closed newest closed first; 25 a page. Each on its own composite index.
 */
export function restockTabBody(tab: 'reported' | 'onOrder' | 'closed'): Record<string, unknown> {
  const from = [{ collectionId: 'purchaseRequests' }];
  if (tab === 'reported') {
    return {
      structuredQuery: {
        from,
        where: statusIs('pending'),
        orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
        limit: 25,
      },
    };
  }
  if (tab === 'onOrder') {
    return {
      structuredQuery: {
        from,
        where: statusIs('ordered'),
        orderBy: [{ field: { fieldPath: 'overdueFrom' }, direction: 'ASCENDING' }],
        limit: 25,
      },
    };
  }
  return {
    structuredQuery: {
      from,
      where: {
        fieldFilter: {
          field: { fieldPath: 'status' },
          op: 'IN',
          value: {
            arrayValue: {
              values: ['received', 'rejected', 'cancelled'].map((s) => ({ stringValue: s })),
            },
          },
        },
      },
      orderBy: [{ field: { fieldPath: 'closedAt' }, direction: 'DESCENDING' }],
      limit: 25,
    },
  };
}

/** The dashboard's and the bell's restock counts (D-125): pending, ordered, overdue at `nowIso`. */
export function restockCountBody(
  kind: 'pending' | 'ordered' | 'overdue',
  nowIso: string,
): Record<string, unknown> {
  const where =
    kind === 'overdue'
      ? {
          compositeFilter: {
            op: 'AND',
            filters: [
              statusIs('ordered'),
              {
                fieldFilter: {
                  field: { fieldPath: 'overdueFrom' },
                  op: 'LESS_THAN_OR_EQUAL',
                  value: { timestampValue: nowIso },
                },
              },
            ],
          },
        }
      : statusIs(kind);
  return {
    structuredAggregationQuery: {
      structuredQuery: { from: [{ collectionId: 'purchaseRequests' }], where },
      aggregations: [{ alias: 'count', count: {} }],
    },
  };
}
