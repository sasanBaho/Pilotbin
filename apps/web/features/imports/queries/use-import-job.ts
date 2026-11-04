'use client';

import { importJobDocSchema, type CompanyId, type ImportJobDoc } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type JobState =
  | { state: 'none' }
  | { state: 'loading' }
  | { state: 'missing' }
  | { state: 'error' }
  | { state: 'ready'; job: ImportJobDoc };

/**
 * One import, live (D-159 §4): the page's step follows its status. One read per change; a
 * 5,000-row commit changes it about 100 times. No ID (Import items): nothing is read.
 */
export function useImportJob(companyId: CompanyId, jobId: string | null): JobState {
  const [state, setState] = useState<JobState>({ state: jobId === null ? 'none' : 'loading' });
  useEffect(() => {
    if (jobId === null) {
      setState({ state: 'none' });
      return undefined;
    }
    if (!/^[A-Za-z0-9]{20}$/.test(jobId)) {
      setState({ state: 'missing' });
      return undefined;
    }
    setState({ state: 'loading' });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        doc(getDb(), 'companies', companyId, 'importJobs', jobId),
        (snapshot) => {
          const parsed = importJobDocSchema.safeParse(snapshot.data());
          setState(
            snapshot.exists() && parsed.success
              ? { state: 'ready', job: parsed.data }
              : { state: 'missing' },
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
  }, [companyId, jobId]);
  return state;
}
