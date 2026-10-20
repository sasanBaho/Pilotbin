'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { companyHref } from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { useMemberships } from '../queries/use-memberships';
import { LoadErrorScreen, LoadingScreen } from './access-screens';
import { CompanyChooser, CreateFirstCompany } from './company-chooser';

/**
 * /onboarding/ — routes a verified user automatically: no companies → create form; exactly one
 * → straight into it; several → the picker. Rendered only under RequireAuth (verified email),
 * which is UX; the callable and the rules enforce verification themselves.
 */
export function OnboardingView() {
  const auth = useAuth();
  const router = useRouter();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const memberships = useMemberships(uid);
  const only =
    memberships.state === 'ready' && memberships.companies.length === 1
      ? memberships.companies[0]
      : undefined;

  useEffect(() => {
    if (only) router.replace(companyHref(only.companyId, 'dashboard'));
  }, [only, router]);

  if (auth.status !== 'signed_in') return null;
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
