import { Suspense, type ReactNode } from 'react';

import { LoadingScreen } from '../../features/company/components/access-screens';
import { CompanyGate } from '../../features/company/components/company-gate';

// useSearchParams() needs a Suspense boundary under static export; the gate renders client-side.
export default function CompanyLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <CompanyGate>{children}</CompanyGate>
    </Suspense>
  );
}
