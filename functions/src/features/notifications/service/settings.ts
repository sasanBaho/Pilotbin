import { notificationSettingsDocSchema, type Clock, type StockAlertChoice } from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { settingsRef } from '../repo/notification-refs';

/**
 * Settings → My notifications (D-180 §4): a manager's own low-stock emails for this company, on
 * (immediately) or off. Class `account`, so it works in every access mode; managers only at launch
 * (`manage_settings`: employees get no alert emails yet). Audited without any address.
 */
export async function updateNotificationSettings(
  context: CompanyContext,
  input: { stockAlerts: StockAlertChoice; requestId: string },
  deps: { clock: Clock },
): Promise<{ stockAlerts: StockAlertChoice }> {
  const nowMs = deps.clock.now().getTime();
  return db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const ref = settingsRef(context.uid, context.companyId);
    const current = notificationSettingsDocSchema.safeParse((await tx.get(ref)).data());
    const before = current.success ? current.data.email.stockAlerts : 'immediate';
    if (before === input.stockAlerts && current.success) return { stockAlerts: before };
    tx.set(ref, {
      email: { stockAlerts: input.stockAlerts },
      updatedAt: Timestamp.fromMillis(nowMs),
      version: current.success ? current.data.version + 1 : 1,
    });
    writeAudit(tx, context, {
      action: 'notifications.settings_updated',
      summary:
        input.stockAlerts === 'off'
          ? 'Turned off low-stock emails for themselves'
          : 'Turned on low-stock emails for themselves',
      targetType: 'member',
      targetId: context.uid,
      metadata: { stockAlerts: input.stockAlerts, before },
      requestId: input.requestId,
    });
    return { stockAlerts: input.stockAlerts };
  });
}
