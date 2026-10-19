import { AuthCard } from '../../features/auth/components/auth-card';
import { RequireAuth } from '../../features/auth/components/require-auth';
import { SignOutButton } from '../../features/auth/components/sign-out-button';

// Placeholder: company creation and the company switcher arrive in Phase 1 task 8.
export default function OnboardingPage() {
  return (
    <RequireAuth>
      <AuthCard title="You're signed in">
        <p className="text-slate-800">Setting up your company comes next.</p>
        <SignOutButton />
      </AuthCard>
    </RequireAuth>
  );
}
