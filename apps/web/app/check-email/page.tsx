import { AuthCard } from '../../features/auth/components/auth-card';
import { CheckEmailPanel } from '../../features/auth/components/check-email-panel';
import { RequireAuth } from '../../features/auth/components/require-auth';

export default function CheckEmailPage() {
  return (
    <RequireAuth requireVerified={false}>
      <AuthCard title="Verify your email">
        <CheckEmailPanel />
      </AuthCard>
    </RequireAuth>
  );
}
