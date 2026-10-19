'use client';

import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { signInWithGoogle } from '../api/auth-client';
import { authErrorMessage } from '../auth-errors';

/** Real Google sign-in needs the pilotbin-dev project; the emulator offers a fake account picker. */
export function GoogleSignInButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onClick() {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (caught) {
      setError(authErrorMessage('google', caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {error ? <FormAlert tone="error">{error}</FormAlert> : null}
      <Button variant="secondary" disabled={busy} onClick={() => void onClick()}>
        Continue with Google
      </Button>
    </div>
  );
}
