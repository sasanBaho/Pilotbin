import { describe, expect, it } from 'vitest';

import {
  employeeCreateVerdict,
  employeeLeaveVerdict,
  memberListVerdict,
  type MemberReads,
} from './member-check-rules';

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

describe('employeeLeaveVerdict (D-102)', () => {
  const denied = { status: 403, code: 'PERMISSION_DENIED' };

  it('passes when the call is PERMISSION_DENIED and the employee is still active', () => {
    expect(employeeLeaveVerdict(denied, 'active')).toBe(true);
  });

  it.each([
    // The old server: the employee left.
    [{ status: 200, code: undefined }, 'removed', 'writes-allowed'],
    // Accepted, even if the document still reads active: the call went through.
    [{ status: 200, code: undefined }, 'active', 'writes-allowed'],
    // Refused, but the document changed anyway.
    [denied, 'removed', 'writes-allowed'],
    [denied, undefined, 'writes-allowed'],
    // Refused for another reason: reported as the response.
    [{ status: 400, code: 'FAILED_PRECONDITION' }, 'active', 'response'],
    [{ status: 401, code: 'UNAUTHENTICATED' }, 'active', 'response'],
    [{ status: 403, code: undefined }, 'active', 'response'],
  ] as const)('%j with status %j is %j', (res, status, verdict) => {
    expect(employeeLeaveVerdict(res, status)).toBe(verdict);
  });
});

describe('employeeCreateVerdict (D-106)', () => {
  const denied = { status: 403, code: 'PERMISSION_DENIED' };

  it('passes when the call is PERMISSION_DENIED and no company was made', () => {
    expect(employeeCreateVerdict(denied, false)).toBe(true);
  });

  it.each([
    // The old server: the company was created.
    [{ status: 200, code: undefined }, true, 'writes-allowed'],
    [{ status: 200, code: undefined }, false, 'writes-allowed'],
    // Refused, but a company exists anyway.
    [denied, true, 'writes-allowed'],
    // Refused for another reason: reported as the response.
    [{ status: 400, code: 'COMPANY_LIMIT_REACHED' }, false, 'response'],
    [{ status: 429, code: 'RATE_LIMITED' }, false, 'response'],
    [{ status: 403, code: undefined }, false, 'response'],
  ] as const)('%j with a company there: %j is %j', (res, exists, verdict) => {
    expect(employeeCreateVerdict(res, exists)).toBe(verdict);
  });
});
