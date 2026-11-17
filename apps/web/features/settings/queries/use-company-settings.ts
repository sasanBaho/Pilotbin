'use client';

import { companyDocSchema, type CompanyId } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { GIVE_UP_MS, NUDGE_MS, restartConnection } from '../../../lib/firebase/connection';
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
    // No first snapshot after NUDGE_MS: a fresh connection (the listener re-attaches by itself);
    // none after GIVE_UP_MS: the error, instead of "Loading settings…" forever (2026-11-17).
    const nudge = setTimeout(() => {
      void restartConnection(getDb());
    }, NUDGE_MS);
    const giveUp = setTimeout(() => {
      setState({ state: 'error' });
    }, GIVE_UP_MS);
    const answered = () => {
      clearTimeout(nudge);
      clearTimeout(giveUp);
    };
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId),
        (snapshot) => {
          answered();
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
          answered();
          setState({ state: 'error' });
        },
      );
    } catch {
      answered();
      setState({ state: 'error' });
    }
    return () => {
      answered();
      unsubscribe?.();
    };
  }, [companyId]);
  return state;
}
