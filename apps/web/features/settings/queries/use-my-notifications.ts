'use client';

import {
  notificationSettingsDocSchema,
  userDocSchema,
  type CompanyId,
  type StockAlertChoice,
} from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type MyNotifications =
  | { state: 'loading' }
  | { state: 'error' }
  | {
      state: 'ready';
      stockAlerts: StockAlertChoice;
      email: string | null;
      emailStatus: 'bounced' | 'complained' | null;
    };

/**
 * The signed-in person's own email choice for this company (missing means on, D-180 §4) and the
 * address alerts go to, with whether it bounced: both self-read documents, live.
 */
export function useMyNotifications(uid: string | null, companyId: CompanyId): MyNotifications {
  const [settings, setSettings] = useState<StockAlertChoice | 'loading' | 'error'>('loading');
  const [user, setUser] = useState<
    { email: string | null; emailStatus: 'bounced' | 'complained' | null } | 'loading' | 'error'
  >('loading');

  useEffect(() => {
    if (uid === null) return undefined;
    const db = getDb();
    const stopSettings = onSnapshot(
      doc(db, 'users', uid, 'notificationSettings', companyId),
      (snap) => {
        const parsed = notificationSettingsDocSchema.safeParse(snap.data());
        setSettings(parsed.success ? parsed.data.email.stockAlerts : 'immediate');
      },
      () => {
        setSettings('error');
      },
    );
    const stopUser = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        const parsed = userDocSchema.safeParse(snap.data());
        setUser(
          parsed.success
            ? {
                email: parsed.data.emailVerified ? parsed.data.email : null,
                emailStatus: parsed.data.emailStatus ?? null,
              }
            : { email: null, emailStatus: null },
        );
      },
      () => {
        setUser('error');
      },
    );
    return () => {
      stopSettings();
      stopUser();
    };
  }, [uid, companyId]);

  if (settings === 'error' || user === 'error') return { state: 'error' };
  if (settings === 'loading' || user === 'loading') return { state: 'loading' };
  return { state: 'ready', stockAlerts: settings, ...user };
}
