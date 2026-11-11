import { callableErrorCode } from '../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../members/member-errors';

/** Deactivating and reactivating a company, in words (D-120). */
export const LIFECYCLE_MESSAGES = {
  deactivate: 'Deactivate company',
  reactivate: 'Reactivate',
  confirmTitle: (name: string) => `Deactivate ${name}?`,
  confirmBody:
    'Everyone loses the ability to make changes, and it leaves the company list. Nothing is deleted. Any manager can reactivate it from “Show deactivated companies”.',
  /** D-178: a paid company's billing goes on while it is deactivated. */
  paidNote:
    'Deactivating doesn’t stop billing. To stop payments, cancel in Billing → Manage billing.',
  deactivated: (name: string) => `${name} is deactivated.`,
  reactivated: (name: string) => `${name} is active again.`,
  suspended:
    'Pilotbin has suspended this company, so it can’t be deactivated or reactivated now. Contact support.',
  bannerBy: (name: string, by: string | null, on: string) =>
    `${name} was deactivated${by === null ? '' : ` by ${by}`} on ${on}. Changes are turned off for everyone.`,
  bannerEmployee: 'You can view it; changes are turned off. Ask a manager if you need it back.',
  employeeOnly: 'Your company has been deactivated. Ask a manager if you need it back.',
  showDeactivated: (n: number) => `Show deactivated companies (${String(n)})`,
  hideDeactivated: 'Hide deactivated companies',
  noActive: 'No active companies.',
} as const;

/** A refused deactivate or reactivate, in words; never the code. */
export function lifecycleErrorText(error: unknown): string {
  switch (callableErrorCode(error)) {
    case 'ENTITLEMENT_BLOCKED':
      return LIFECYCLE_MESSAGES.suspended;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    default:
      return MEMBER_MESSAGES.retry;
  }
}
