import { RequireAuth } from '../../features/auth/components/require-auth';
import { OnboardingView } from '../../features/company/components/onboarding-views';

// Verified email required: unverified users are sent to /check-email/ first (UX; the
// createCompany callable and the rules enforce verification on their own).
export default function OnboardingPage() {
  return (
    <RequireAuth>
      <OnboardingView />
    </RequireAuth>
  );
}
