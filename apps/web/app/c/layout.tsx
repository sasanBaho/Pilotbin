import { Suspense, type ReactNode } from 'react';

import { RequireAuth } from '../../features/auth/components/require-auth';
import { LoadingScreen } from '../../features/company/components/access-screens';
import { CompanyGate } from '../../features/company/components/company-gate';
import { CompanyShell } from '../../features/company/components/company-shell';

// Signed-out or unverified users are redirected first; only then is the company checked.
// useSearchParams() needs a Suspense boundary under static export; the gate renders client-side.
// The shell (company name, switcher) renders only for an active member, inside the gate.
export default function CompanyLayout({ children }: { children: ReactNode }) {
  return (
    <RequireAuth>
      <Suspense fallback={<LoadingScreen />}>
        <CompanyGate>
          <CompanyShell>{children}</CompanyShell>
        </CompanyGate>
      </Suspense>
    </RequireAuth>
  );
}
