import {
  EMPLOYEE_SWITCH_KEYS,
  employeeSwitches,
  type CompanyDoc,
  type EmployeeSwitches,
  type FollowUpSettings,
  type UpdateCompanyInput,
  type UpdateCompanyResult,
  type UpdateCompanySettingsInput,
} from '@pilotbin/shared';

import { callableErrorCode } from '../../lib/errors/callable-error';

/**
 * The settings page's sections (D-068 §5, simplified by D-070: no units, no phone or address,
 * follow-up in days; D-135 adds what employees can do) and how a save meets a concurrent edit. Both
 * callables check one shared company `version`; each section remembers the version and values it
 * started from (its base) and sends only its own fields.
 */
export interface ProfileValues {
  name: string;
  timezone: string;
}

export interface SectionValues {
  profile: ProfileValues;
  stock: boolean;
  followUp: FollowUpSettings;
  /** What employees can do (D-135): what is stored, over the defaults. */
  employees: EmployeeSwitches;
}

export type SectionKey = keyof SectionValues;

export interface Versioned<V> {
  version: number;
  values: V;
}

export function sectionValues(company: CompanyDoc): SectionValues {
  const { minDaysBeforeFirst, minDaysBetween, maxPerRequest } = company.settings.followUp;
  return {
    profile: { name: company.name, timezone: company.timezone },
    stock: company.settings.allowNegativeStock,
    followUp: { minDaysBeforeFirst, minDaysBetween, maxPerRequest },
    employees: employeeSwitches(company.settings),
  };
}

/** Key order and absent optional fields don't matter; array order does. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

export function sameValues(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

type ProfileChanges = UpdateCompanyInput['changes'];
type SettingsChanges = UpdateCompanySettingsInput['changes'];

/** Only the profile fields that differ. */
export function profileChanges(from: ProfileValues, to: ProfileValues): ProfileChanges | null {
  const changes: ProfileChanges = {};
  if (from.name !== to.name) changes.name = to.name;
  if (from.timezone !== to.timezone) changes.timezone = to.timezone;
  return Object.keys(changes).length === 0 ? null : changes;
}

export const stockChanges = (from: boolean, to: boolean): SettingsChanges | null =>
  from === to ? null : { allowNegativeStock: to };

export const followUpChanges = (
  from: FollowUpSettings,
  to: FollowUpSettings,
): SettingsChanges | null => (sameValues(from, to) ? null : { followUp: to });

/**
 * All five action switches, whenever one differs (D-135: a save stores all five). Only those
 * five: the writer takes exactly them until "See item costs" gets its own (D-136 slice A3), and
 * would refuse the whole save over a sixth key.
 */
export function employeesChanges(
  from: EmployeeSwitches,
  to: EmployeeSwitches,
): SettingsChanges | null {
  if (EMPLOYEE_SWITCH_KEYS.every((key) => from[key] === to[key])) return null;
  return {
    employees: Object.fromEntries(EMPLOYEE_SWITCH_KEYS.map((key) => [key, to[key]])) as Record<
      (typeof EMPLOYEE_SWITCH_KEYS)[number],
      boolean
    >,
  };
}

export type SaveOutcome<V> =
  | { kind: 'saved'; version: number }
  | { kind: 'unchanged' }
  | { kind: 'conflict'; server: Versioned<V> };

/**
 * Saves one section from its base (D-068 decision 8):
 * - nothing differs from the base → `unchanged`, no call;
 * - sent with the **base** version, never the live one, so another manager's edit to these
 *   fields is never overwritten unseen;
 * - on STALE_VERSION the server's current values of **this section** are compared with the base.
 *   Unchanged (only other sections moved) → one silent retry with the server's version.
 *   Changed → `conflict`, and the person chooses. A second STALE_VERSION on the retry is also a
 *   conflict; there is no loop.
 * Every other error is thrown for the caller's message.
 */
export async function saveWithRebase<V, C>({
  base,
  next,
  diff,
  send,
  readServer,
}: {
  base: Versioned<V>;
  next: V;
  diff: (from: V, to: V) => C | null;
  send: (expectedVersion: number, changes: C) => Promise<UpdateCompanyResult>;
  readServer: () => Promise<Versioned<V>>;
}): Promise<SaveOutcome<V>> {
  const changes = diff(base.values, next);
  if (changes === null) return { kind: 'unchanged' };

  const attempt = async (version: number): Promise<SaveOutcome<V>> => {
    const result = await send(version, changes);
    return result.changed ? { kind: 'saved', version: result.version } : { kind: 'unchanged' };
  };
  const isStale = (error: unknown) => callableErrorCode(error) === 'STALE_VERSION';

  try {
    return await attempt(base.version);
  } catch (error) {
    if (!isStale(error)) throw error;
  }
  const server = await readServer();
  if (!sameValues(server.values, base.values)) return { kind: 'conflict', server };
  try {
    return await attempt(server.version);
  } catch (error) {
    if (!isStale(error)) throw error;
  }
  return { kind: 'conflict', server: await readServer() };
}
