'use client';

import { companyNameSchema, isValidTimeZone, type CompanyId } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export interface CompanyHeader {
  name: string | null;
  /** The company's IANA time zone; dates in the /c area are shown in it (D-068). */
  timeZone: string | null;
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
