import { describe, expect, it } from 'vitest';

import {
  audienceFlowVerdict,
  confirmFlowVerdict,
  type AudienceFlow,
  type ConfirmFlow,
} from './confirm-check-rules';

/** cloud-check-items' confirm-request line (D-093, D-109). */
const PASSING: ConfirmFlow = {
  tooMany: { status: 400, code: 'CONFIRM_TOO_MANY_ITEMS', wroteAnything: false },
  sent: {
    status: 200,
    code: undefined,
    itemCount: 200,
    requestItems: 200,
    flagged: 200,
    touched: 0,
  },
  answered: {
    status: 200,
    code: undefined,
    confirmOnMovement: true,
    requestItemAnswered: true,
    itemCleared: true,
    remaining: 199,
  },
  cancelled: { status: 200, code: undefined, requestStatus: 'cancelled', stillFlagged: 0 },
};

const change = <K extends keyof ConfirmFlow>(key: K, part: Partial<ConfirmFlow[K]>) => ({
  ...PASSING,
  [key]: { ...PASSING[key], ...part },
});

describe('confirmFlowVerdict', () => {
  it('passes the whole flow', () => {
    expect(confirmFlowVerdict(PASSING)).toBe(true);
  });

  it.each([
    // The 201st: refused, by the right code, with nothing written.
    [change('tooMany', { status: 200, code: undefined }), { label: 'writes-allowed' }],
    [change('tooMany', { wroteAnything: true }), { label: 'writes-allowed' }],
    [change('tooMany', { code: 'PERMISSION_DENIED' }), { response: 'tooMany' }],
    // The 200.
    [change('sent', { status: 403, code: 'PERMISSION_DENIED' }), { response: 'sent' }],
    [change('sent', { itemCount: 199 }), { count: 'items', value: 199 }],
    [change('sent', { requestItems: 150 }), { count: 'documents', value: 150 }],
    [change('sent', { flagged: 3 }), { count: 'items', value: 3 }],
    [change('sent', { touched: 1 }), { label: 'items-touched' }],
    // The answer.
    [change('answered', { status: 400, code: 'QUANTITY_CHANGED' }), { response: 'answered' }],
    [change('answered', { confirmOnMovement: false }), { label: 'not-answered' }],
    [change('answered', { requestItemAnswered: false }), { label: 'not-answered' }],
    [change('answered', { itemCleared: false }), { label: 'not-answered' }],
    [change('answered', { remaining: 200 }), { count: 'remaining', value: 200 }],
    // The cancel.
    [change('cancelled', { status: 403, code: 'PERMISSION_DENIED' }), { response: 'cancelled' }],
    [change('cancelled', { requestStatus: 'open' }), { label: 'not-cancelled' }],
    [change('cancelled', { stillFlagged: 199 }), { count: 'items', value: 199 }],
  ] as const)('%#: %j', (flow, verdict) => {
    expect(confirmFlowVerdict(flow)).toEqual(verdict);
  });
});

/** cloud-check-items' audience line (D-111). */
const AUDIENCE: AudienceFlow = {
  toManager: { status: 200, code: undefined, id: 'reqManagerAAAAAAAAA1' },
  toEveryone: { status: 200, code: undefined, id: 'reqEveryoneAAAAAAAA1' },
  stored: true,
  removed: { status: 404, code: 'MEMBER_NOT_FOUND', wroteAnything: false },
  employeeGet: 403,
  listEveryone: { kind: 'ok', ids: ['reqEveryoneAAAAAAAA1'] },
  listMine: { kind: 'ok', ids: [] },
  sumEveryone: { kind: 'sum', value: 1 },
  sumMine: { kind: 'sum', value: 0 },
  itemPage: { kind: 'ok', ids: [] },
};

describe('audienceFlowVerdict', () => {
  it('passes the whole flow', () => {
    expect(audienceFlowVerdict(AUDIENCE)).toBe(true);
  });

  it.each<[Partial<AudienceFlow>, unknown]>([
    // The two sends.
    [{ toManager: { status: 400, code: 'INVALID_INPUT', id: '' } }, { response: 'toManager' }],
    [{ toEveryone: { status: 200, code: undefined, id: '' } }, { response: 'toEveryone' }],
    [{ stored: false }, { label: 'wrong-audience' }],
    // The removed account: refused by MEMBER_NOT_FOUND, nothing written.
    [
      { removed: { status: 200, code: undefined, wroteAnything: true } },
      { label: 'writes-allowed' },
    ],
    [
      { removed: { status: 404, code: 'MEMBER_NOT_FOUND', wroteAnything: true } },
      { label: 'writes-allowed' },
    ],
    [
      { removed: { status: 400, code: 'INVALID_INPUT', wroteAnything: false } },
      { response: 'removed' },
    ],
    // The employee can't get the manager-only request.
    [{ employeeGet: 200 }, { label: 'reads-allowed' }],
    [{ employeeGet: 500 }, { httpStatus: 500 }],
    // Indexes and refusals of the employee's own queries.
    [{ sumEveryone: { kind: 'index-building' } }, { label: 'index-building' }],
    [{ listMine: { kind: 'index-missing' } }, { label: 'index-missing' }],
    [{ itemPage: { kind: 'refused', status: 403 } }, { httpStatus: 403 }],
    [{ listEveryone: { kind: 'refused', status: 403 } }, { httpStatus: 403 }],
    // What they see.
    [{ listMine: { kind: 'ok', ids: ['reqManagerAAAAAAAAA1'] } }, { label: 'reads-allowed' }],
    [
      { listEveryone: { kind: 'ok', ids: ['reqEveryoneAAAAAAAA1', 'reqManagerAAAAAAAAA1'] } },
      { label: 'reads-allowed' },
    ],
    [{ listEveryone: { kind: 'ok', ids: [] } }, { label: 'wrong-results' }],
    [{ itemPage: { kind: 'ok', ids: ['reqManagerAAAAAAAAA1'] } }, { label: 'reads-allowed' }],
    [{ sumEveryone: { kind: 'sum', value: 2 } }, { count: 'remaining', value: 2 }],
    [{ sumMine: { kind: 'sum', value: 1 } }, { count: 'remaining', value: 1 }],
    [{ sumMine: { kind: 'ok', ids: [] } }, { count: 'remaining', value: -1 }],
  ])('fails %#', (part, verdict) => {
    expect(audienceFlowVerdict({ ...AUDIENCE, ...part })).toEqual(verdict);
  });
});
