import { describe, expect, it } from 'vitest';

import { memberListVerdict, type MemberReads } from './member-check-rules';

/** cloud-check-items' member-list line (D-096). */
const PASSING: MemberReads = {
  employeeOwn: 200,
  employeeOther: 403,
  employeeList: 403,
  managerList: 200,
};

describe('memberListVerdict', () => {
  it('passes when the employee reads only their own document and the manager lists', () => {
    expect(memberListVerdict(PASSING)).toBe(true);
  });

  it.each([
    [{ employeeOwn: 403 }, { label: 'control-refused' }],
    [{ employeeOwn: 404 }, { label: 'control-refused' }],
    [{ managerList: 403 }, { label: 'control-refused' }],
    // The old rules (every member reads every member).
    [{ employeeOther: 200 }, { label: 'reads-allowed' }],
    [{ employeeList: 200 }, { label: 'reads-allowed' }],
    [{ employeeOther: 200, employeeList: 200 }, { label: 'reads-allowed' }],
    // Refused, but not by the rules: reported as the status.
    [{ employeeOther: 401 }, { httpStatus: 401 }],
    [{ employeeList: 404 }, { httpStatus: 404 }],
    [{ employeeList: 500 }, { httpStatus: 500 }],
  ] as const)('%j fails with %j', (change, verdict) => {
    expect(memberListVerdict({ ...PASSING, ...change })).toEqual(verdict);
  });
});
