import Link from 'next/link';

import { AuthCard } from '../../features/auth/components/auth-card';
import { GoogleSignInButton } from '../../features/auth/components/google-sign-in-button';
import { RedirectIfSignedIn } from '../../features/auth/components/require-auth';
import { SignInForm } from '../../features/auth/components/sign-in-form';
import { CapturePlanChoice } from '../../features/billing/components/capture-plan-choice';
import { PendingInviteHint } from '../../features/invite/components/invite-view';
import { ROUTES } from '../../lib/routes/app-routes';

export default function LoginPage() {
  return (
    <>
      {/* Outside the redirect: a signed-in person's plan choice is kept too (D-178). */}
      <CapturePlanChoice />
      <RedirectIfSignedIn>
        <AuthCard title="Sign in to Pilotbin">
          <PendingInviteHint />
          <SignInForm />
          <GoogleSignInButton />
          <nav aria-label="Account help" className="flex flex-col items-start text-sm">
            <Link
              className="inline-flex min-h-11 items-center text-link underline underline-offset-2"
              href={ROUTES.resetPassword}
            >
              Forgot your password?
            </Link>
            <Link
              className="inline-flex min-h-11 items-center text-link underline underline-offset-2"
              href={ROUTES.signup}
            >
              New to Pilotbin? Create an account
            </Link>
          </nav>
        </AuthCard>
      </RedirectIfSignedIn>
    </>
  );
}
