'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ROUTES } from '../../../lib/routes/app-routes';
import { signOutUser } from '../../auth/api/auth-client';
import { clearReferenceNames } from '../../items/queries/reference-names';

/** Header end, on the navy header: who is signed in, and a way out. */
export function AccountActions({ email }: { email: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onSignOut() {
    setBusy(true);
    try {
      await signOutUser();
      clearReferenceNames();
      router.replace(ROUTES.login);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-3">
      {email ? (
        <span className="hidden truncate text-sm text-on-navy-muted sm:inline">{email}</span>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => void onSignOut()}
        className="min-h-11 flex-none px-2 font-medium text-on-navy underline underline-offset-2 disabled:text-on-navy-muted"
      >
        Sign out
      </button>
    </div>
  );
}
