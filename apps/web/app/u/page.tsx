import { Suspense } from 'react';

import { LoadingScreen } from '../../features/company/components/access-screens';
import { UnsubscribeView } from '../../features/unsubscribe/components/unsubscribe-view';

// The alert email's unsubscribe link (D-180 §8): /u/?t=<token>, no sign-in.
export default function UnsubscribePage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
      <UnsubscribeView />
    </Suspense>
  );
}
