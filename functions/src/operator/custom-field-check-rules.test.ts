import { describe, expect, it } from 'vitest';

import { someFieldVerdict } from './custom-field-check-rules';

/** cloud-check-items' line for a field only some items have (D-115). */
const F = 'voltageAAAAAAAAAAAA1';
const OK = { status: 200, code: undefined };
const REFUSED = { status: 400, code: 'INVALID_INPUT' };
const HELD = { status: 200, custom: { [F]: '12 V' } as Record<string, unknown> };
const NONE = { status: 200, custom: {} as Record<string, unknown> };
const passing = {
  calls: [OK, OK, OK],
  fieldId: F,
  value: '12 V',
  reads: [HELD, NONE],
  refusals: [REFUSED, REFUSED],
  fieldsBefore: 1,
  fieldsAfter: 1,
  storedAfter: { required: false, appliesTo: 'some' },
};

describe('someFieldVerdict', () => {
  it('passes: shown on the item with the value, not on the other; both refusals wrote nothing', () => {
    expect(someFieldVerdict(passing)).toBe(true);
  });

  it.each([
    ['a call failed', { calls: [OK, { status: 400, code: 'X' }, OK] }, { response: 1 }],
    ['no field ID', { fieldId: undefined }, { label: 'no-item-id' }],
    ['a read refused', { reads: [{ status: 403, custom: undefined }, NONE] }, { httpStatus: 403 }],
    [
      'the value missing',
      { reads: [{ status: 200, custom: {} }, NONE] },
      { label: 'field-not-shown' },
    ],
    [
      'a different value',
      { reads: [{ status: 200, custom: { [F]: '9 V' } }, NONE] },
      { label: 'field-not-shown' },
    ],
    [
      'shown on the second item',
      { reads: [HELD, { status: 200, custom: { [F]: '' } }] },
      { label: 'field-shown' },
    ],
    ['required plus "some" accepted', { refusals: [REFUSED, OK] }, { label: 'writes-allowed' }],
    [
      'refused for another reason',
      { refusals: [{ status: 409, code: 'NAME_TAKEN' }, REFUSED] },
      { response: 3 },
    ],
    ['a field written anyway', { fieldsAfter: 2 }, { label: 'writes-allowed' }],
    [
      'the field made required',
      { storedAfter: { required: true, appliesTo: 'some' } },
      { label: 'writes-allowed' },
    ],
    [
      'the field moved to all',
      { storedAfter: { required: false, appliesTo: 'all' } },
      { label: 'writes-allowed' },
    ],
    ['the field gone', { storedAfter: undefined }, { label: 'writes-allowed' }],
  ] as const)('%s', (_, change, verdict) => {
    expect(someFieldVerdict({ ...passing, ...change })).toEqual(verdict);
  });
});
