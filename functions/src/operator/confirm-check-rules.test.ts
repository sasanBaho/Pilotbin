import { describe, expect, it } from 'vitest';

import { confirmFlowVerdict, type ConfirmFlow } from './confirm-check-rules';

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
