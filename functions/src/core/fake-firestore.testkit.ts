/**
 * An in-memory Firestore for service unit tests (test-only; never imported by production code).
 * Documents by path, equality and range filters, limit, `count()`, `tx.get`/`getAll`, and
 * transactions whose writes are buffered and applied only on commit. `beforeCommit` runs between an attempt and its
 * commit and may change the store and throw an ABORTED error, as a concurrent transaction would:
 * the attempt's writes are discarded and `fn` runs again (up to five attempts, like the SDK).
 */

import { FieldValue, Timestamp } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;
type Filter = { field: string; op: '==' | '<=' | '!='; value: unknown };

export interface FakeStore {
  docs: Map<string, Data>;
  /** Committed writes, in order. */
  committed: Array<{ op: string; path: string; data?: Data }>;
  attempts: number;
  /** getAll calls of the last transaction attempts, as path lists. */
  reads: string[][];
  beforeCommit?: ((attempt: number) => void) | undefined;
  autoId: number;
  /**
   * Documents read inside transactions, as Firestore bills them: one per document fetched, at least
   * one per query (an empty result is one read), one per count of up to 1,000 matches.
   */
  billedReads?: number | undefined;
}

export function createFakeStore(): FakeStore {
  return { docs: new Map(), committed: [], attempts: 0, reads: [], autoId: 0 };
}

const comparable = (value: unknown): unknown =>
  typeof value === 'object' && value !== null && 'toMillis' in value
    ? (value as { toMillis(): number }).toMillis()
    : value;

/**
 * Firestore `update` semantics: dotted keys are field paths into maps, and FieldValue.delete()
 * removes the field. Returns new objects; the stored document is replaced, never mutated.
 */
function applyUpdate(current: Data, changes: Data): Data {
  const next: Data = { ...current };
  for (const [key, value] of Object.entries(changes)) {
    const parts = key.split('.');
    let target = next;
    for (const part of parts.slice(0, -1)) {
      const child = target[part];
      target[part] = typeof child === 'object' && child !== null ? { ...(child as Data) } : {};
      target = target[part] as Data;
    }
    const last = parts.at(-1) ?? key;
    if (value instanceof FieldValue && value.isEqual(FieldValue.delete())) {
      Reflect.deleteProperty(target, last);
    } else target[last] = value;
  }
  return next;
}

/** FieldValue.serverTimestamp() at the top level becomes the time of the commit, as in Firestore. */
function resolveServerTimestamps(data: Data): Data {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      value instanceof FieldValue && value.isEqual(FieldValue.serverTimestamp())
        ? Timestamp.now()
        : value,
    ]),
  );
}

export function fakeAdmin(store: FakeStore) {
  interface Snapshot {
    id: string;
    ref: Ref;
    exists: boolean;
    data(): Data | undefined;
    get(field: string): unknown;
  }
  interface Ref {
    path: string;
    id: string;
    collection(name: string): Collection;
    get(): Promise<Snapshot>;
  }
  interface Query {
    colPath: string;
    filters: Filter[];
    max: number | undefined;
    where(field: string, op: '==' | '<=' | '!=', value: unknown): Query;
    limit(n: number): Query;
    count(): Aggregate;
    get(): Promise<{ docs: Snapshot[]; size: number; empty: boolean }>;
  }
  interface Aggregate {
    countOf: Query;
  }
  interface Collection extends Query {
    doc(id?: string): Ref;
  }

  const snapshot = (path: string): Snapshot => {
    const data = store.docs.get(path);
    return {
      id: path.split('/').pop() ?? '',
      ref: ref(path),
      exists: data !== undefined,
      data: () => (data === undefined ? undefined : { ...data }),
      get: (field) => data?.[field],
    };
  };

  const runQuery = (q: Query) => {
    const depth = q.colPath.split('/').length + 1;
    const docs = [...store.docs.keys()]
      .filter((p) => p.startsWith(`${q.colPath}/`) && p.split('/').length === depth)
      .sort()
      .filter((p) =>
        q.filters.every(({ field, op, value }) => {
          // A dotted field reads a map's entry (`custom.<fieldId>`), as Firestore does.
          const raw = field
            .split('.')
            .reduce<unknown>(
              (at, key) => (at as Record<string, unknown> | undefined)?.[key],
              store.docs.get(p),
            );
          const actual = comparable(raw);
          const expected = comparable(value);
          if (op === '==') return actual === expected;
          // Firestore's `!=` never matches a document without the field.
          if (op === '!=') return raw !== undefined && actual !== expected;
          return (actual as number) <= (expected as number);
        }),
      )
      .slice(0, q.max ?? Number.MAX_SAFE_INTEGER)
      .map(snapshot);
    return { docs, size: docs.length, empty: docs.length === 0 };
  };

  const query = (colPath: string, filters: Filter[], max?: number): Query => ({
    colPath,
    filters,
    max,
    where: (field, op, value) => query(colPath, [...filters, { field, op, value }], max),
    limit: (n) => query(colPath, filters, n),
    count: () => ({ countOf: query(colPath, filters, max) }),
    get: () => Promise.resolve(runQuery(query(colPath, filters, max))),
  });

  const collection = (path: string): Collection => ({
    ...query(path, []),
    doc: (id) => {
      store.autoId += 1;
      return ref(`${path}/${id ?? `auto${String(store.autoId).padStart(16, '0')}`}`);
    },
  });

  function ref(path: string): Ref {
    return {
      path,
      id: path.split('/').pop() ?? '',
      collection: (name) => collection(`${path}/${name}`),
      get: () => Promise.resolve(snapshot(path)),
    };
  }

  const apply = (op: string, path: string, written?: Data) => {
    const data = written === undefined ? undefined : resolveServerTimestamps(written);
    if (op === 'create') {
      if (store.docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 });
      store.docs.set(path, { ...data });
    } else if (op === 'set') store.docs.set(path, { ...data });
    else if (op === 'update') {
      const current = store.docs.get(path);
      if (current === undefined) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
      store.docs.set(path, applyUpdate(current, data ?? {}));
    } else if (op === 'delete') store.docs.delete(path);
    store.committed.push({ op, path, ...(data === undefined ? {} : { data }) });
  };

  const db = {
    doc: ref,
    collection,
    // Like Firestore: `maxAttempts` tries (default 5), then ABORTED.
    runTransaction: async <T>(
      fn: (tx: unknown) => Promise<T>,
      options: { maxAttempts?: number } = {},
    ): Promise<T> => {
      for (let attempt = 1; attempt <= (options.maxAttempts ?? 5); attempt += 1) {
        store.attempts = attempt;
        const buffered: Array<[string, string, Data | undefined]> = [];
        const tx = {
          get: (target: Ref | Query | Aggregate) => {
            const bill = (n: number) => {
              if (store.billedReads !== undefined) store.billedReads += n;
            };
            if ('countOf' in target) {
              const { size } = runQuery(target.countOf);
              bill(Math.max(1, Math.ceil(size / 1000)));
              return Promise.resolve({ data: () => ({ count: size }) });
            }
            if ('filters' in target) {
              const result = runQuery(target);
              bill(Math.max(1, result.size));
              return Promise.resolve(result);
            }
            bill(1);
            return Promise.resolve(snapshot(target.path));
          },
          getAll: (...refs: Ref[]) => {
            store.reads.push(refs.map((r) => r.path));
            if (store.billedReads !== undefined) store.billedReads += refs.length;
            return Promise.resolve(refs.map((r) => snapshot(r.path)));
          },
          create: (r: Ref, data: Data) => buffered.push(['create', r.path, data]),
          set: (r: Ref, data: Data) => buffered.push(['set', r.path, data]),
          update: (r: Ref, data: Data) => buffered.push(['update', r.path, data]),
          delete: (r: Ref) => buffered.push(['delete', r.path, undefined]),
        };
        const result = await fn(tx);
        try {
          store.beforeCommit?.(attempt);
        } catch (error) {
          if ((error as { code?: unknown }).code === 10) continue; // ABORTED: retry
          throw error;
        }
        for (const [op, path, data] of buffered) apply(op, path, data);
        return result;
      }
      throw Object.assign(new Error('Too much contention'), { code: 10 });
    },
  };
  return { db: () => db };
}

/** What a concurrent transaction's conflict looks like to the SDK. */
export const aborted = () => Object.assign(new Error('ABORTED'), { code: 10 });
