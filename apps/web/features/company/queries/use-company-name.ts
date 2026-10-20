'use client';

import { companyNameSchema, type CompanyId } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

/**
 * The active company's name for the header. Read only inside CompanyGate (an active member;
 * rules allow members to read companies/{cid}). Null while loading or if it can't be read; the
 * header then shows no name rather than an error, since the gate already decided access.
 */
export function useCompanyName(companyId: CompanyId): string | null {
  const [name, setName] = useState<string | null>(null);

  useEffect(() => {
    setName(null);
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId),
        (snapshot) => {
          const parsed = companyNameSchema.safeParse(snapshot.get('name'));
          setName(parsed.success ? parsed.data : null);
        },
        () => {
          setName(null);
        },
      );
    } catch {
      setName(null);
    }
    return () => unsubscribe?.();
  }, [companyId]);

  return name;
}
