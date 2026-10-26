import { beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => {
  const ref = (path: string): Record<string, unknown> => ({
    path,
    collection: (name: string) => ({ doc: (id: string) => ref(`${path}/${name}/${id}`) }),
  });
  return { doc: ref };
});
vi.mock('../../../core/admin', () => ({ db: () => admin }));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('firebase-functions/logger', () => log);

import type { CompanyContext } from '../../../core/company-context';
import { readItemRequest, STALE_POINTER_WARNING } from './confirm-requests';

const CID = '0123456789abcdef0123456789abcdef';
const RID = 'reqAAAAAAAAAAAAAAAA1';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const context = { companyId: CID, uid: 'alice', displayName: 'Alice' } as CompanyContext;
const ts = { seconds: 0, nanoseconds: 0, toMillis: () => 0 };
const REQUEST = `companies/${CID}/confirmRequests/${RID}`;
const REQUEST_ITEM = `${REQUEST}/requestItems/${ITEM}`;

const request = (fields: Record<string, unknown> = {}) => ({
  message: 'Please confirm quantity.',
  scope: { kind: 'items' },
  itemCount: 2,
  remaining: 1,
  status: 'open',
  dueAt: ts,
  createdBy: 'alice',
  createdByName: 'Alice',
  createdAt: ts,
  updatedAt: ts,
  ...fields,
});
const requestItem = (status = 'open') => ({ itemName: 'Ink', unit: 'each', status });

/** A transaction over these documents (by path); anything else is missing. */
function tx(docs: Record<string, unknown>) {
  const getAll = vi.fn((...refs: Array<{ path: string }>) =>
    Promise.resolve(
      refs.map((r) => ({ exists: r.path in docs, data: () => docs[r.path], id: r.path })),
    ),
  );
  return { getAll } as unknown as Parameters<typeof readItemRequest>[0];
}

/** The reads a transaction made, from the spy behind it. */
const readsOf = (t: Parameters<typeof readItemRequest>[0]) =>
  (t as unknown as { getAll: { mock: { calls: unknown[] } } }).getAll.mock.calls.length;

const pending = { confirmRequestId: RID, pendingConfirm: true } as Parameters<
  typeof readItemRequest
>[3];

beforeEach(() => {
  log.warn.mockReset();
});

describe('readItemRequest (D-093, D-109): a broken request never blocks a stock change', () => {
  it('no request on the item: nothing read, nothing logged', async () => {
    const t = tx({});
    expect(await readItemRequest(t, context, ITEM, {} as typeof pending)).toBeNull();
    expect(readsOf(t)).toBe(0);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('open request, open item: open, nothing logged', async () => {
    const found = await readItemRequest(
      tx({ [REQUEST]: request(), [REQUEST_ITEM]: requestItem() }),
      context,
      ITEM,
      pending,
    );
    expect(found).toMatchObject({ confirmRequestId: RID, open: true });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['the request is missing', {}],
    [
      'the request is done',
      {
        [REQUEST]: request({ status: 'done', remaining: 0, doneAt: ts }),
        [REQUEST_ITEM]: requestItem(),
      },
    ],
    [
      'the request is cancelled',
      {
        [REQUEST]: request({
          status: 'cancelled',
          cancelledBy: 'alice',
          cancelledByName: 'Alice',
          cancelledAt: ts,
        }),
        [REQUEST_ITEM]: requestItem(),
      },
    ],
    [
      'the request is unreadable',
      { [REQUEST]: { status: 'open', junk: true }, [REQUEST_ITEM]: requestItem() },
    ],
    ['its request item is missing', { [REQUEST]: request() }],
    [
      'its request item was answered already',
      { [REQUEST]: request(), [REQUEST_ITEM]: requestItem('answered') },
    ],
    [
      'its request item is unreadable',
      { [REQUEST]: request(), [REQUEST_ITEM]: { status: 'open' } },
    ],
  ])('%s: not open, no throw, one count-only warning', async (_, docs) => {
    const found = await readItemRequest(tx(docs), context, ITEM, pending);
    expect(found).toMatchObject({ confirmRequestId: RID, open: false });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(STALE_POINTER_WARNING, { staleConfirmPointers: 1 });
    // Nothing that names anything: no company, request, item or user ID, no message.
    const logged = JSON.stringify(log.warn.mock.calls);
    for (const secret of [CID, RID, ITEM, 'alice', 'Please confirm']) {
      expect(logged).not.toContain(secret);
    }
  });
});
