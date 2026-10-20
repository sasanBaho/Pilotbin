import { RequireAuth } from '../../features/auth/components/require-auth';
import { CompaniesView } from '../../features/company/components/onboarding-views';

// The company switcher (D-056). Same verified-email gate as /onboarding/.
export default function CompaniesPage() {
  return (
    <RequireAuth>
      <CompaniesView />
    </RequireAuth>
  );
}
