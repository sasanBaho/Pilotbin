'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { PageFrame } from '../../../components/ui/page-frame';
import { track } from '../../../lib/analytics/analytics';
import { companyHref } from '../../../lib/routes/company-href';
import { ROUTES } from '../../../lib/routes/app-routes';
import { signOutUser } from '../../auth/api/auth-client';
import { useAuth } from '../../auth/auth-provider';
import { RequireAuth } from '../../auth/components/require-auth';
import { LoadErrorScreen, LoadingScreen } from '../../company/components/access-screens';
import { readItemLinkId } from '../item-link';
import { clearPendingItem, savePendingItem } from '../pending-item';
import { useScanResult } from '../queries/use-scan-result';

export const SCAN_MESSAGES = {
  opening: 'Opening the item…',
  notFoundTitle: "This label doesn't match an item you can open",
  notFoundBody:
    'It may have been archived, or it belongs to a company your account isn’t a member of.',
  signedInAs: (email: string) => `Signed in as ${email}`,
  switchAccount: 'Switch account',
  myCompanies: 'Go to my companies',
} as const;

/**
 * /i/?id=… (D-179): where a QR label leads. Signed out (or not yet verified), the item is kept
 * for this tab while the person signs in, and sign-in comes back here (`afterSignIn`). Signed
 * in, the item opens in the company that holds it, or one "not found" says nothing about why.
 */
export function ScanView() {
  const itemId = readItemLinkId(useSearchParams());
  const auth = useAuth();
  const needsSignIn =
    auth.status === 'signed_out' || (auth.status === 'signed_in' && !auth.emailVerified);

  useEffect(() => {
    if (needsSignIn && itemId !== null) savePendingItem(itemId);
  }, [needsSignIn, itemId]);

  return (
    <RequireAuth>
      <ScanResolver itemId={itemId} />
    </RequireAuth>
  );
}

function ScanResolver({ itemId }: { itemId: string | null }) {
  const auth = useAuth();
  const router = useRouter();
  const user = auth.status === 'signed_in' ? auth.user : null;
  const result = useScanResult(itemId, user?.uid ?? null);

  useEffect(() => {
    if (result.state === 'loading' || result.state === 'error') return;
    // Answered: the pending item has done its job either way.
    clearPendingItem();
    if (result.state === 'found' && itemId !== null) {
      // A label scanned with the phone's own camera app (D-179).
      track('qr_scanned', {});
      router.replace(companyHref(result.companyId, 'item', { item: itemId, from: 'scan' }));
    }
  }, [result, itemId, router]);

  if (result.state === 'error') return <LoadErrorScreen />;
  if (result.state === 'not_found') {
    return <ItemNotFound itemId={itemId} email={user?.email ?? null} />;
  }
  return <LoadingScreen label={SCAN_MESSAGES.opening} />;
}

/**
 * The same screen for every reason (no such item, another company's, archived, a membership
 * gone): no company or item name, nothing that differs between the cases. The person's own
 * email, so someone on the wrong account sees it.
 */
export function ItemNotFound({ itemId, email }: { itemId: string | null; email: string | null }) {
  const [switching, setSwitching] = useState(false);
  return (
    <PageFrame title={SCAN_MESSAGES.notFoundTitle}>
      <p className="text-fg">{SCAN_MESSAGES.notFoundBody}</p>
      {email === null ? null : <p className="text-fg-muted">{SCAN_MESSAGES.signedInAs(email)}</p>}
      <div className="flex flex-col gap-3 sm:flex-row">
        <button
          type="button"
          disabled={switching}
          className="inline-flex min-h-12 items-center justify-center rounded-full bg-primary px-5 font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-60"
          onClick={() => {
            setSwitching(true);
            // Back here after signing in with the other account.
            if (itemId !== null) savePendingItem(itemId);
            void signOutUser({ keepPendingItem: true }).catch(() => {
              setSwitching(false);
            });
          }}
        >
          {SCAN_MESSAGES.switchAccount}
        </button>
        <a
          href={ROUTES.companies}
          className="inline-flex min-h-12 items-center justify-center rounded-full border border-border-strong bg-surface px-5 font-semibold text-fg hover:bg-surface-sunken"
        >
          {SCAN_MESSAGES.myCompanies}
        </a>
      </div>
    </PageFrame>
  );
}
