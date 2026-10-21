'use client';

import { companyDocSchema, type CompanyId } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { sectionValues, type SectionValues, type Versioned } from '../settings-model';

export type CompanySettingsState =
  { state: 'loading' } | { state: 'ready'; company: Versioned<SectionValues> } | { state: 'error' };

/**
 * companies/{cid}, live (members may read it, D-050), as the settings page's sections plus the
 * shared `version`. A document that doesn't match the schema is an error, as it is on the server.
 */
export function useCompanySettings(companyId: CompanyId): CompanySettingsState {
  const [state, setState] = useState<CompanySettingsState>({ state: 'loading' });
  useEffect(() => {
    setState({ state: 'loading' });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId),
        (snapshot) => {
          const parsed = companyDocSchema.safeParse(snapshot.data());
          setState(
            parsed.success
              ? {
                  state: 'ready',
                  company: { version: parsed.data.version, values: sectionValues(parsed.data) },
                }
              : { state: 'error' },
          );
        },
        () => {
          setState({ state: 'error' });
        },
      );
    } catch {
      setState({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [companyId]);
  return state;
}
