import type { ItemQuerySpec, SourcePlan } from '@pilotbin/shared';

/**
 * The client side of the items cloud check (D-081): Firestore reads as a signed-in member would
 * make them, over the REST API, so the real rules, App Check and composite indexes decide. Pure
 * functions only; the check does the requests.
 */

const OPS = { '==': 'EQUAL', '>=': 'GREATER_THAN_OR_EQUAL', '<': 'LESS_THAN' } as const;

function value(v: string | boolean): Record<string, string | boolean> {
  return typeof v === 'boolean' ? { booleanValue: v } : { stringValue: v };
}

/** A list spec (packages/shared item-list.ts) as a REST `runQuery` body on `items`. */
export function runQueryBody(spec: ItemQuerySpec): Record<string, unknown> {
  return {
    structuredQuery: {
      from: [{ collectionId: 'items' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: spec.where.map((w) => ({
            fieldFilter: { field: { fieldPath: w.field }, op: OPS[w.op], value: value(w.value) },
          })),
        },
      },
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
