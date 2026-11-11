import Link from 'next/link';

import { AuthCard } from '../../features/auth/components/auth-card';
import { GoogleSignInButton } from '../../features/auth/components/google-sign-in-button';
import { RedirectIfSignedIn } from '../../features/auth/components/require-auth';
import { SignUpForm } from '../../features/auth/components/sign-up-form';
import { CapturePlanChoice } from '../../features/billing/components/capture-plan-choice';
import { PendingInviteHint } from '../../features/invite/components/invite-view';
import { ROUTES } from '../../lib/routes/app-routes';

export default function SignUpPage() {
  return (
    <>
      {/* The plan chosen on the pricing page, kept for the billing page (D-178). */}
      <CapturePlanChoice />
      <RedirectIfSignedIn>
        <AuthCard title="Create your account">
          <PendingInviteHint />
          <SignUpForm />
          <GoogleSignInButton />
          <p className="text-sm">
            Already have an account?{' '}
            <Link
              className="inline-flex min-h-11 items-center text-link underline underline-offset-2"
              href={ROUTES.login}
            >
              Sign in
            </Link>
          </p>
        </AuthCard>
      </RedirectIfSignedIn>
    </>
  );
}
