import Link from 'next/link';

import { AuthCard } from '../../features/auth/components/auth-card';
import { GoogleSignInButton } from '../../features/auth/components/google-sign-in-button';
import { RedirectIfSignedIn } from '../../features/auth/components/require-auth';
import { SignInForm } from '../../features/auth/components/sign-in-form';
import { ROUTES } from '../../lib/routes/app-routes';

export default function LoginPage() {
  return (
    <RedirectIfSignedIn>
      <AuthCard title="Sign in to Pilotbin">
        <SignInForm />
        <GoogleSignInButton />
        <nav aria-label="Account help" className="flex flex-col gap-2 text-sm">
          <Link className="text-blue-700 underline" href={ROUTES.resetPassword}>
            Forgot your password?
          </Link>
          <Link className="text-blue-700 underline" href={ROUTES.signup}>
            New to Pilotbin? Create an account
          </Link>
        </nav>
      </AuthCard>
    </RedirectIfSignedIn>
  );
}
