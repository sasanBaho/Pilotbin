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
