'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';

import { COMPANY_HOME, companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { onboardingDestination } from '../../invite/redirects';
import { useMemberships } from '../queries/use-memberships';
import { LoadErrorScreen, LoadingScreen } from './access-screens';
import { CompanyChooser, CreateFirstCompany } from './company-chooser';

/**
 * /onboarding/ — routes a verified user automatically: no companies → create form; exactly one
 * active company → straight into it; otherwise the picker (deactivated ones wait there, D-120). Rendered only under RequireAuth (verified email),
 * which is UX; the callable and the rules enforce verification themselves.
 */
export function OnboardingView() {
  const auth = useAuth();
  const router = useRouter();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  // A pending invite comes first (D-068): a new user must not be offered "Create your company".
  const [toInvite] = useState(() => onboardingDestination());
  const memberships = useMemberships(toInvite === null ? uid : null);
  // Deactivated companies (D-120) never open by themselves: they wait on the company list.
  const active =
    memberships.state === 'ready'
      ? memberships.companies.filter((company) => !company.deactivated)
      : [];
  const only = active.length === 1 ? active[0] : undefined;

  useEffect(() => {
    if (toInvite !== null) router.replace(toInvite);
    else if (only) router.replace(companyHref(only.companyId, COMPANY_HOME));
  }, [toInvite, only, router]);

  if (auth.status !== 'signed_in') return null;
  if (toInvite !== null) return <LoadingScreen label="Opening your invitation…" />;
  if (memberships.state === 'loading') return <LoadingScreen label="Loading your companies…" />;
  if (memberships.state === 'error') return <LoadErrorScreen />;
  if (only) return <LoadingScreen label={`Opening ${only.companyName}…`} />;
  if (memberships.companies.length === 0) return <CreateFirstCompany user={auth.user} />;
  return <CompanyChooser user={auth.user} companies={memberships.companies} />;
}

/** /companies/ — the company switcher: always the picker (or the create form with none). */
export function CompaniesView() {
  const auth = useAuth();
  const memberships = useMemberships(auth.status === 'signed_in' ? auth.user.uid : null);

  if (auth.status !== 'signed_in') return null;
  if (memberships.state === 'loading') return <LoadingScreen label="Loading your companies…" />;
  if (memberships.state === 'error') return <LoadErrorScreen />;
  if (memberships.companies.length === 0) return <CreateFirstCompany user={auth.user} />;
  return <CompanyChooser user={auth.user} companies={memberships.companies} />;
}
