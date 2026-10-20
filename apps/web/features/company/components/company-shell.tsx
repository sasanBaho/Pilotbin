'use client';

import type { ReactNode } from 'react';

import { BrandMark } from '../../../components/ui/page-frame';
import { ROUTES } from '../../../lib/routes/app-routes';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../company-context';
import { useCompanyName } from '../queries/use-company-name';
import { AccountActions } from './account-actions';

/** Header for every /c page: the company name and the company switcher. Inside CompanyGate. */
export function CompanyShell({ children }: { children: ReactNode }) {
  const { companyId } = useActiveCompany();
  const name = useCompanyName(companyId);
  const auth = useAuth();

  return (
    <div className="flex min-h-screen flex-col">
      <div aria-hidden="true" className="bg-brand-gradient h-1.5" />
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-surface px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <BrandMark />
          {name ? (
            <span className="truncate font-semibold text-fg-muted" aria-label={`Company: ${name}`}>
              {name}
            </span>
          ) : null}
        </div>
        <nav aria-label="Account" className="flex items-center gap-1">
          <a
            href={ROUTES.companies}
            className="inline-flex min-h-11 items-center px-2 font-medium text-link underline underline-offset-2"
          >
            Switch company
          </a>
          <AccountActions email={auth.status === 'signed_in' ? auth.user.email : null} />
        </nav>
      </header>
      <div className="flex-1 px-4 py-6">{children}</div>
    </div>
  );
}
