'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';
import { createContext, useContext } from 'react';

export interface ActiveCompany {
  companyId: CompanyId;
  role: MemberRole;
}

export const CompanyContext = createContext<ActiveCompany | null>(null);

/** The verified company for pages under /c. Only available inside CompanyGate. */
export function useActiveCompany(): ActiveCompany {
  const company = useContext(CompanyContext);
  if (company === null) {
    throw new Error('useActiveCompany must be used inside CompanyGate');
  }
  return company;
}
