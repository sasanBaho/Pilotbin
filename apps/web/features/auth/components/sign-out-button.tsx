'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { ROUTES } from '../../../lib/routes/app-routes';
import { signOutUser } from '../api/auth-client';

export function SignOutButton({ variant = 'secondary' }: { variant?: 'secondary' | 'link' }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    try {
      await signOutUser();
      router.replace(ROUTES.login);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button variant={variant} disabled={busy} onClick={() => void onClick()}>
      Sign out
    </Button>
  );
}
