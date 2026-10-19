import { Suspense, type ReactNode } from 'react';

import { RequireAuth } from '../../features/auth/components/require-auth';
import { LoadingScreen } from '../../features/company/components/access-screens';
import { CompanyGate } from '../../features/company/components/company-gate';

// Signed-out or unverified users are redirected first; only then is the company checked.
// useSearchParams() needs a Suspense boundary under static export; the gate renders client-side.
export default function CompanyLayout({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <Suspense fallback={<LoadingScreen />}>
        <CompanyGate>{children}</CompanyGate>
      </Suspense>
    </RequireAuth>
  );
}
