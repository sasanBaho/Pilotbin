'use client';

import {
  EMPLOYEE_SWITCH_DEFAULTS,
  resolveCapability,
  type Capability,
  type EmployeeSwitches,
} from '@pilotbin/shared';
import { useRef } from 'react';

import { callableErrorCode } from '../../lib/errors/callable-error';

/**
 * What a member may do in this company (D-135), for screens: the role, and for an employee the
 * company's live switches (`useCompanyHeader().switches`). Missing switches mean the defaults, as
 * on the server. Screens only reflect this; the callables decide (S-2).
 */
export function canDo(
  role: unknown,
  capability: Capability,
  switches: EmployeeSwitches | undefined,
): boolean {
  return resolveCapability(role, capability, switches ?? EMPLOYEE_SWITCH_DEFAULTS);
}

/** The employee-switch words (D-135 §6.3, §8.2, §5.3). */
export const EMPLOYEE_SWITCH_MESSAGES = {
  askToAdd: 'Ask a manager to add items.',
  managerReceives: 'A manager records deliveries in this company.',
  onOrderTellManager:
    'This item is on order. If this is the delivery, tell a manager so they can receive it and close the order.',
  justTurnedOff: 'A manager has just turned this off for employees.',
  levelsOff: 'A manager has turned off setting low-stock levels for employees.',
} as const;

/**
 * The latest value, for a save's `catch`: the switch may change while the call is in flight, and
 * the closure would still hold the value from when the save started.
 */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/**
 * A save refused because a manager turned the switch off meanwhile (§5.3): PERMISSION_DENIED,
 * and the live switch now says no. Anything else keeps its usual message.
 */
export function turnedOffMeanwhile(error: unknown, stillAllowed: boolean): boolean {
  return callableErrorCode(error) === 'PERMISSION_DENIED' && !stillAllowed;
}
