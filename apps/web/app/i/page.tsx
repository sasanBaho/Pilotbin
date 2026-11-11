import { Suspense } from 'react';

import { LoadingScreen } from '../../features/company/components/access-screens';
import { ScanView } from '../../features/scan/components/scan-view';

// Where a QR label leads (D-179): /i/?id=<itemId>. The ID is in the query, as every app route's
// IDs are (D-042); useSearchParams() needs a Suspense boundary under static export.
export default function ItemLinkPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <ScanView />
    </Suspense>
  );
}
