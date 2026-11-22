import {
  notificationSettingsDocSchema,
  type CompanyId,
  type SmsStockAlertChoice,
} from '@pilotbin/shared';
import { doc, getDoc } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';

/**
 * The person's own text choice for this company (D-202): `on`, `off`, or null when they haven't
 * decided (no document, or no `sms`). One self-read document (rules: the person only), read only
 * when the company has chosen them.
 */
export async function ownTextChoice(
  uid: string,
  companyId: CompanyId,
): Promise<SmsStockAlertChoice | null> {
  const snap = await getDoc(doc(getDb(), 'users', uid, 'notificationSettings', companyId));
  const parsed = notificationSettingsDocSchema.safeParse(snap.data());
  return parsed.success ? (parsed.data.sms?.stockAlerts ?? null) : null;
}
