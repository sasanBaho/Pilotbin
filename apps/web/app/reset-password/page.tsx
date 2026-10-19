import Link from 'next/link';

import { AuthCard } from '../../features/auth/components/auth-card';
import { ResetPasswordForm } from '../../features/auth/components/reset-password-form';
import { ROUTES } from '../../lib/routes/app-routes';

export default function ResetPasswordPage() {
  return (
    <AuthCard title="Reset your password">
      <ResetPasswordForm />
      <Link className="text-sm text-blue-700 underline" href={ROUTES.login}>
        Back to sign in
      </Link>
    </AuthCard>
  );
}
