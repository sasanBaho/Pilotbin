import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  CONFIRM_DUE_DAYS,
  CONFIRM_MESSAGE_MAX,
  CONFIRM_REQUEST_MAX_ITEMS,
  CONFIRM_REQUEST_MAX_OPEN,
  cancelConfirmRequestInputSchema,
  confirmRequestedEventId,
  sendConfirmRequestInputSchema,
  confirmRequestDocSchema,
  confirmRequestItemDocSchema,
} from './confirm-requests';
import { itemDocSchema } from './inventory';
import { stockMovementDocSchema } from './movements';
import { ts, UID, validDocs } from './test-fixtures';

const request = validDocs['companies/{cid}/confirmRequests/{requestId}'];
const answered = validDocs['companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}'];
const item = validDocs['companies/{cid}/items/{itemId}'];
const movement = validDocs['companies/{cid}/stockMovements/{movementId}'];
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const without = (value: object, ...keys: string[]) =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

describe('confirm requests (D-093, D-109)', () => {
  it("the owner's numbers (D-109), pinned as written, not through the constants", () => {
    expect([CONFIRM_MESSAGE_MAX, CONFIRM_REQUEST_MAX_ITEMS, CONFIRM_REQUEST_MAX_OPEN]).toEqual([
      300, 200, 20,
    ]);
    expect(CONFIRM_DUE_DAYS).toEqual({ default: 7, min: 1, max: 30 });
    expect(ok(confirmRequestDocSchema, { ...request, message: 'x'.repeat(300) })).toBe(true);
    expect(ok(confirmRequestDocSchema, { ...request, message: 'x'.repeat(301) })).toBe(false);
    expect(ok(confirmRequestDocSchema, { ...request, itemCount: 200, remaining: 1 })).toBe(true);
    expect(ok(confirmRequestDocSchema, { ...request, itemCount: 201, remaining: 1 })).toBe(false);
  });

  it('accepts an open request', () => {
    expect(ok(confirmRequestDocSchema, request)).toBe(true);
  });

  it('the message: 1–300 characters of single-line plain text', () => {
    expect(
      ok(confirmRequestDocSchema, { ...request, message: 'x'.repeat(CONFIRM_MESSAGE_MAX) }),
    ).toBe(true);
    for (const message of ['', '   ', 'x'.repeat(CONFIRM_MESSAGE_MAX + 1), 'a\u0007b']) {
      expect(ok(confirmRequestDocSchema, { ...request, message }), JSON.stringify(message)).toBe(
        false,
      );
    }
  });

  it('stored as one line: whitespace, line breaks included, is folded (the note rules, D-086)', () => {
    const parsed = confirmRequestDocSchema.parse({ ...request, message: '  Please\n confirm  ' });
    expect(parsed.message).toBe('Please confirm');
  });

  it('the scope: chosen items, a category or a location (with its ID), nothing else', () => {
    expect(ok(confirmRequestDocSchema, { ...request, scope: { kind: 'items' } })).toBe(true);
    expect(
      ok(confirmRequestDocSchema, {
        ...request,
        scope: { kind: 'location', id: 'locAAAAAAAAAAAAAAAA1' },
      }),
    ).toBe(true);
    for (const scope of [
      { kind: 'category' },
      { kind: 'items', id: 'catAAAAAAAAAAAAAAAA1' },
      { kind: 'supplier', id: 'supAAAAAAAAAAAAAAAA1' },
      { kind: 'category', id: '../x' },
    ]) {
      expect(ok(confirmRequestDocSchema, { ...request, scope }), JSON.stringify(scope)).toBe(false);
    }
  });

  it('at most 200 items; never more remaining than asked', () => {
    expect(
      ok(confirmRequestDocSchema, {
        ...request,
        itemCount: CONFIRM_REQUEST_MAX_ITEMS,
        remaining: 1,
      }),
    ).toBe(true);
    expect(
      ok(confirmRequestDocSchema, { ...request, itemCount: CONFIRM_REQUEST_MAX_ITEMS + 1 }),
    ).toBe(false);
    expect(ok(confirmRequestDocSchema, { ...request, itemCount: 0, remaining: 0 })).toBe(false);
    expect(ok(confirmRequestDocSchema, { ...request, remaining: 4 })).toBe(false);
    expect(ok(confirmRequestDocSchema, { ...request, itemCount: 2.5 })).toBe(false);
  });

  it('states: open has items left; done exactly at 0 with doneAt; cancelled says who and when', () => {
    expect(ok(confirmRequestDocSchema, { ...request, remaining: 0 })).toBe(false);
    expect(
      ok(confirmRequestDocSchema, { ...request, status: 'done', remaining: 0, doneAt: ts() }),
    ).toBe(true);
    expect(ok(confirmRequestDocSchema, { ...request, status: 'done', remaining: 0 })).toBe(false);
    expect(
      ok(confirmRequestDocSchema, { ...request, status: 'done', remaining: 1, doneAt: ts() }),
    ).toBe(false);
    expect(ok(confirmRequestDocSchema, { ...request, doneAt: ts() })).toBe(false);
    const cancelled = { cancelledBy: UID, cancelledByName: 'Alice Manager', cancelledAt: ts() };
    expect(ok(confirmRequestDocSchema, { ...request, status: 'cancelled', ...cancelled })).toBe(
      true,
    );
    expect(
      ok(confirmRequestDocSchema, { ...request, status: 'cancelled', remaining: 0, ...cancelled }),
    ).toBe(true);
    expect(ok(confirmRequestDocSchema, { ...request, status: 'cancelled' })).toBe(false);
    expect(
      ok(confirmRequestDocSchema, {
        ...request,
        status: 'cancelled',
        ...without(cancelled, 'cancelledAt'),
      }),
    ).toBe(false);
    expect(ok(confirmRequestDocSchema, { ...request, ...cancelled })).toBe(false);
  });

  it('a request item: answered with the whole answer, open or archived with none of it', () => {
    expect(ok(confirmRequestItemDocSchema, answered)).toBe(true);
    const bare = without(
      answered,
      'movementId',
      'answeredBy',
      'answeredByName',
      'answeredAt',
      'answeredQuantity',
    );
    expect(ok(confirmRequestItemDocSchema, { ...bare, status: 'open' })).toBe(true);
    expect(ok(confirmRequestItemDocSchema, { ...bare, status: 'archived' })).toBe(true);
    expect(ok(confirmRequestItemDocSchema, { ...bare, status: 'answered' })).toBe(false);
    for (const key of [
      'movementId',
      'answeredBy',
      'answeredByName',
      'answeredAt',
      'answeredQuantity',
    ]) {
      expect(ok(confirmRequestItemDocSchema, without(answered, key)), key).toBe(false);
    }
    expect(ok(confirmRequestItemDocSchema, { ...answered, status: 'open' })).toBe(false);
    expect(ok(confirmRequestItemDocSchema, { ...answered, status: 'archived' })).toBe(false);
    expect(ok(confirmRequestItemDocSchema, { ...answered, injected: true })).toBe(false);
  });
});

describe('the item fields (D-093): pendingConfirm and confirmRequestId together, or neither', () => {
  it('both, or neither', () => {
    expect(ok(itemDocSchema, item)).toBe(true);
    expect(
      ok(itemDocSchema, {
        ...item,
        pendingConfirm: true,
        confirmRequestId: 'reqAAAAAAAAAAAAAAAA1',
      }),
    ).toBe(true);
    expect(ok(itemDocSchema, { ...item, pendingConfirm: true })).toBe(false);
    expect(ok(itemDocSchema, { ...item, confirmRequestId: 'reqAAAAAAAAAAAAAAAA1' })).toBe(false);
  });

  it('pendingConfirm is exactly true (cleared by removing it, never false)', () => {
    expect(
      ok(itemDocSchema, {
        ...item,
        pendingConfirm: false,
        confirmRequestId: 'reqAAAAAAAAAAAAAAAA1',
      }),
    ).toBe(false);
    expect(ok(itemDocSchema, { ...item, pendingConfirm: false })).toBe(false);
  });

  it('confirmRequestId is an auto ID', () => {
    expect(ok(itemDocSchema, { ...item, pendingConfirm: true, confirmRequestId: '../x' })).toBe(
      false,
    );
  });
});

describe('the movement field (D-109): an answer is a manual stock change', () => {
  const manual = {
    ...movement,
    previousQuantity: 14,
    newQuantity: 11,
    delta: -3,
    source: { type: 'manual' },
    mode: 'set',
  };

  it('a manual movement may say which request it answered', () => {
    expect(
      ok(stockMovementDocSchema, { ...manual, confirm: { requestId: 'reqAAAAAAAAAAAAAAAA1' } }),
    ).toBe(true);
    expect(ok(stockMovementDocSchema, manual)).toBe(true);
  });

  it('no other kind of movement answers one; the field is exactly { requestId }', () => {
    expect(
      ok(stockMovementDocSchema, { ...movement, confirm: { requestId: 'reqAAAAAAAAAAAAAAAA1' } }),
    ).toBe(false);
    expect(ok(stockMovementDocSchema, { ...manual, confirm: {} })).toBe(false);
    expect(ok(stockMovementDocSchema, { ...manual, confirm: { requestId: 'x/y' } })).toBe(false);
    expect(
      ok(stockMovementDocSchema, {
        ...manual,
        confirm: { requestId: 'reqAAAAAAAAAAAAAAAA1', extra: 1 },
      }),
    ).toBe(false);
  });
});

describe('indexes (D-093, D-109)', () => {
  const file = JSON.parse(
    readFileSync(new URL('../../../../firebase/firestore.indexes.json', import.meta.url), 'utf8'),
  ) as {
    indexes: Array<{ collectionGroup: string }>;
    fieldOverrides: Array<{ collectionGroup: string; fieldPath: string; indexes: unknown[] }>;
  };

  it('the Requests list: status, then newest first', () => {
    expect(file.indexes.filter((index) => index.collectionGroup === 'confirmRequests')).toEqual([
      {
        collectionGroup: 'confirmRequests',
        queryScope: 'COLLECTION',
        fields: [
          { fieldPath: 'status', order: 'ASCENDING' },
          { fieldPath: 'createdAt', order: 'DESCENDING' },
        ],
      },
    ]);
  });

  it('confirmRequestId is never queried: its single-field index is exempted', () => {
    expect(
      file.fieldOverrides.filter((override) => override.fieldPath === 'confirmRequestId'),
    ).toEqual([{ collectionGroup: 'items', fieldPath: 'confirmRequestId', indexes: [] }]);
  });

  it('the request items need no index or exemption of their own (requestItems is in none)', () => {
    expect(
      [...file.indexes, ...file.fieldOverrides].filter(
        (entry) => entry.collectionGroup === 'requestItems',
      ),
    ).toEqual([]);
  });

  it('pendingConfirm keeps its automatic index (the Items banner counts on it)', () => {
    expect(
      file.fieldOverrides.filter((override) => override.fieldPath === 'pendingConfirm'),
    ).toEqual([]);
  });
});

describe("the callables' inputs (slice 2)", () => {
  const base = {
    companyId: '0123456789abcdef0123456789abcdef',
    requestId: '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a',
    message: 'Please confirm quantity.',
  };
  const id = 'itemAAAAAAAAAAAAAAA1';
  const send = (extra: Record<string, unknown>) =>
    sendConfirmRequestInputSchema.safeParse({ ...base, ...extra }).success;

  it('chosen items (1–200, no repeats), or a category or location', () => {
    expect(send({ scope: { kind: 'items', itemIds: [id] } })).toBe(true);
    expect(
      send({
        scope: {
          kind: 'items',
          itemIds: Array.from({ length: 200 }, (_, i) => `item${String(i).padStart(16, '0')}`),
        },
      }),
    ).toBe(true);
    expect(send({ scope: { kind: 'category', id } })).toBe(true);
    expect(send({ scope: { kind: 'location', id } })).toBe(true);
    for (const scope of [
      { kind: 'items', itemIds: [] },
      { kind: 'items', itemIds: [id, id] },
      {
        kind: 'items',
        itemIds: Array.from({ length: 201 }, (_, i) => `item${String(i).padStart(16, '0')}`),
      },
      { kind: 'items', itemIds: ['../x'] },
      { kind: 'category' },
      { kind: 'supplier', id },
    ]) {
      expect(send({ scope }), JSON.stringify(scope).slice(0, 60)).toBe(false);
    }
  });

  it('due in 1–30 whole days, or the default; the message by the shared rules; nothing else', () => {
    const scope = { kind: 'items', itemIds: [id] };
    expect(send({ scope, dueDays: 1 })).toBe(true);
    expect(send({ scope, dueDays: 30 })).toBe(true);
    for (const dueDays of [0, 31, 1.5, -1]) expect(send({ scope, dueDays })).toBe(false);
    expect(send({ scope, message: '' })).toBe(false);
    expect(send({ scope, message: 'x'.repeat(301) })).toBe(false);
    expect(send({ scope, extra: true })).toBe(false);
  });

  it('cancel names one request', () => {
    expect(
      cancelConfirmRequestInputSchema.safeParse({
        companyId: base.companyId,
        requestId: base.requestId,
        confirmRequestId: id,
      }).success,
    ).toBe(true);
    expect(
      cancelConfirmRequestInputSchema.safeParse({
        companyId: base.companyId,
        requestId: base.requestId,
        confirmRequestId: '../x',
      }).success,
    ).toBe(false);
    // Nothing else: no message, scope or anything a send takes.
    expect(
      cancelConfirmRequestInputSchema.safeParse({ ...base, confirmRequestId: id }).success,
    ).toBe(false);
  });

  it('one event per request, keyed by it', () => {
    expect(confirmRequestedEventId('reqAAAAAAAAAAAAAAAA1')).toBe(
      'confirm_requested_reqAAAAAAAAAAAAAAAA1',
    );
  });
});
