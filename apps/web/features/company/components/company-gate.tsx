'use client';

import { useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';

import { readCompanyId } from '../../../lib/routes/company-href';
import { CompanyContext } from '../company-context';
import { useCompanyAccess } from '../queries/use-company-access';
import { LoadErrorScreen, LoadingScreen, NoAccessScreen } from './access-screens';

/**
 * Wraps every /c page: validates the company ID from the URL and renders children only for an
 * active member. UX only — Firestore rules and callables enforce access independently (S-2, S-3).
 */
export function CompanyGate({ children }: { children: ReactNode }) {
  const companyId = readCompanyId(useSearchParams());
  const access = useCompanyAccess(companyId);

  switch (access.state) {
    case 'loading':
      return <LoadingScreen />;
    case 'no_access':
      return <NoAccessScreen />;
    case 'error':
      return <LoadErrorScreen />;
    case 'active':
      return (
        <CompanyContext value={{ companyId: access.companyId, role: access.role }}>
          {children}
        </CompanyContext>
      );
  }
}
