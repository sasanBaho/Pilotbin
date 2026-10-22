'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { BrandMark } from '../../../components/ui/page-frame';
import { ROUTES } from '../../../lib/routes/app-routes';
import { companyHref, isCompanyPage, type CompanyPage } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../company-context';
import { EntitlementContext, useEntitlementLoader } from '../entitlement-context';
import { useCompanyHeader } from '../queries/use-company-name';
import { AccountActions } from './account-actions';
import { BlockedScreen } from './blocked-screen';
import { TrialBanner } from './trial-banner';

/**
 * Catalog, Settings and Activity are offered to managers only (D-068 decision 11, D-069 decision
 * 10, D-073); the pages and the server (callables, rules) check again.
 */
const NAV: Array<{ page: CompanyPage; label: string; managersOnly?: true }> = [
  { page: 'dashboard', label: 'Dashboard' },
  { page: 'members', label: 'Members' },
  { page: 'catalog', label: 'Catalog', managersOnly: true },
  { page: 'settings', label: 'Settings', managersOnly: true },
  { page: 'activity', label: 'Activity', managersOnly: true },
];

/**
 * Every /c page (inside CompanyGate): the company name and switcher, the company navigation,
 * the trial banner, and the company's entitlement for the pages below (D-068). A blocked company
 * shows the suspended screen instead of the page, except the members page, where managers may
 * still remove members and revoke invites and everyone may leave (D-067 decision 1).
 */
export function CompanyShell({ children }: { children: ReactNode }) {
  const { companyId, role } = useActiveCompany();
  const header = useCompanyHeader(companyId);
  const auth = useAuth();
  const pathname = usePathname();
  const entitlement = useEntitlementLoader(companyId);
  const blocked = entitlement.entitlement.state === 'blocked';
  const onMembers = isCompanyPage(pathname, 'members');

  return (
    <EntitlementContext value={entitlement}>
      <div className="flex min-h-screen flex-col">
        <div aria-hidden="true" className="bg-brand-gradient h-1.5" />
        <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border bg-surface px-4 py-2">
          <div className="flex min-w-0 items-center gap-3">
            <BrandMark />
            {header.name ? (
              <span
                className="truncate font-semibold text-fg-muted"
                aria-label={`Company: ${header.name}`}
              >
                {header.name}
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
        <nav aria-label="Company" className="border-b border-border bg-surface px-2">
          <ul className="mx-auto flex max-w-3xl flex-wrap gap-1">
            {NAV.filter((item) => role === 'manager' || item.managersOnly !== true).map(
              ({ page, label }) => {
                const current = isCompanyPage(pathname, page);
                return (
                  <li key={page}>
                    <a
                      href={companyHref(companyId, page)}
                      aria-current={current ? 'page' : undefined}
                      className={`inline-flex min-h-11 items-center border-b-2 px-3 font-semibold ${
                        current
                          ? 'border-primary text-fg'
                          : 'border-transparent text-fg-muted hover:text-fg'
                      }`}
                    >
                      {label}
                    </a>
                  </li>
                );
              },
            )}
          </ul>
        </nav>
        <TrialBanner entitlement={entitlement.entitlement} role={role} timeZone={header.timeZone} />
        <div className="flex-1 px-4 py-6">
          {blocked && !onMembers ? (
            <BlockedScreen companyId={companyId} companyName={header.name} role={role} />
          ) : (
            children
          )}
        </div>
      </div>
    </EntitlementContext>
  );
}
