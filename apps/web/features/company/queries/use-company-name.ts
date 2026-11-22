'use client';

import {
  companyNameSchema,
  companySmsAlertsSchema,
  currencyOf,
  currencySchema,
  employeeSwitches,
  employeeSwitchesSchema,
  followUpSettingsSchema,
  isValidTimeZone,
  type CompanyId,
  type CompanySmsAlerts,
  type Currency,
  type EmployeeSwitches,
  type FollowUpSettings,
} from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export interface CompanyHeader {
  name: string | null;
  /** The company's IANA time zone; dates in the /c area are shown in it (D-068). */
  timeZone: string | null;
  /** Who deactivated it and when (D-120); null while active, loading or unreadable. */
  deactivation?: { byName: string | null; atMs: number } | null;
  /** The follow-up limits (D-126: the restock card says when Follow up becomes possible). */
  followUp?: FollowUpSettings | null;
  /**
   * What employees can do (D-135), live: a manager's save shows without a reload. Missing (while
   * loading, or nothing stored) means the defaults, as on the server; it decides anyway.
   */
  switches?: EmployeeSwitches;
  /** The company's currency (D-136), live; missing while loading. Nothing stored is USD. */
  currency?: Currency;
  /** The company's low-stock texts (D-202), live: who it chose. Null when off or unreadable. */
  smsAlerts?: CompanySmsAlerts | null;
}

/** The company document's `deactivation`, if it is deactivated and well formed. */
function deactivationOf(snapshot: { get: (field: string) => unknown }) {
  if (snapshot.get('status') !== 'deactivated') return null;
  const at = snapshot.get('deactivation.at');
  const byName = snapshot.get('deactivation.byName');
  const atMs =
    typeof at === 'object' && at !== null && 'toMillis' in at
      ? (at as { toMillis(): number }).toMillis()
      : null;
  if (atMs === null) return null;
  return { byName: typeof byName === 'string' && byName !== '' ? byName : null, atMs };
}

function switchesOf(value: unknown): EmployeeSwitches {
  const parsed = employeeSwitchesSchema.safeParse(value);
  return employeeSwitches(parsed.success ? { employees: parsed.data } : undefined);
}

function currencyOrUndefined(value: unknown): Currency | undefined {
  const parsed = currencySchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function smsAlertsOf(value: unknown): CompanySmsAlerts | null {
  const parsed = companySmsAlertsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function followUpOf(value: unknown): FollowUpSettings | null {
  const parsed = followUpSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The active company's name and time zone, live. Read only inside CompanyGate (an active member;
 * rules allow members to read companies/{cid}). Fields are null while loading or if unreadable;
 * the header then shows no name rather than an error, since the gate already decided access.
 */
export function useCompanyHeader(companyId: CompanyId): CompanyHeader {
  const [header, setHeader] = useState<CompanyHeader>({ name: null, timeZone: null });

  useEffect(() => {
    setHeader({ name: null, timeZone: null });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId),
        (snapshot) => {
          const name = companyNameSchema.safeParse(snapshot.get('name'));
          const zone: unknown = snapshot.get('timezone');
          setHeader({
            name: name.success ? name.data : null,
            timeZone: typeof zone === 'string' && isValidTimeZone(zone) ? zone : null,
            deactivation: deactivationOf(snapshot),
            followUp: followUpOf(snapshot.get('settings.followUp')),
            switches: switchesOf(snapshot.get('settings.employees')),
            currency: currencyOf({
              currency: currencyOrUndefined(snapshot.get('settings.currency')),
            }),
            smsAlerts: smsAlertsOf(snapshot.get('settings.smsAlerts')),
          });
        },
        () => {
          setHeader({ name: null, timeZone: null });
        },
      );
    } catch {
      setHeader({ name: null, timeZone: null });
    }
    return () => unsubscribe?.();
  }, [companyId]);

  return header;
}

export function useCompanyName(companyId: CompanyId): string | null {
  return useCompanyHeader(companyId).name;
}
