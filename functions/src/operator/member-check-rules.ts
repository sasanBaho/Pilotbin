/**
 * cloud-check-items' member-list line (D-096), as a pure verdict over the HTTP statuses of four
 * Firestore REST reads: the employee's own member document (the control), the manager's document
 * and the list as the employee (both must be refused), and the list as the manager.
 */
export interface MemberReads {
  employeeOwn: number;
  employeeOther: number;
  employeeList: number;
  managerList: number;
}

export type MemberVerdict =
  true | { label: 'control-refused' | 'reads-allowed' } | { httpStatus: number };

export function memberListVerdict(reads: MemberReads): MemberVerdict {
  if (reads.employeeOwn !== 200) return { label: 'control-refused' };
  for (const status of [reads.employeeOther, reads.employeeList]) {
    if (status === 200) return { label: 'reads-allowed' };
    if (status !== 403) return { httpStatus: status };
  }
  return reads.managerList === 200 || { label: 'control-refused' };
}

/**
 * cloud-check-items' leave line (D-102): the employee's own `leaveCompany` must be refused with
 * PERMISSION_DENIED, and their member document must still be active afterwards. A 200 or a
 * changed status is `writes-allowed`; any other refusal is reported as the response.
 */
export function employeeLeaveVerdict(
  res: { status: number; code: string | undefined },
  memberStatusAfter: unknown,
): true | 'writes-allowed' | 'response' {
  if (res.status === 200 || memberStatusAfter !== 'active') return 'writes-allowed';
  return res.code === 'PERMISSION_DENIED' || 'response';
}

/**
 * cloud-check-items' create-company line (D-106): an employee-only account's `createCompany` must
 * be refused with PERMISSION_DENIED, and no company may exist at the ID that call would have
 * made. A 200 or a company there is `writes-allowed`; any other refusal is the response.
 */
export function employeeCreateVerdict(
  res: { status: number; code: string | undefined },
  companyExists: boolean,
): true | 'writes-allowed' | 'response' {
  if (res.status === 200 || companyExists) return 'writes-allowed';
  return res.code === 'PERMISSION_DENIED' || 'response';
}
