import {
  notificationSettingsDocSchema,
  type Clock,
  type SmsStockAlertChoice,
  type StockAlertChoice,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { settingsRef } from '../repo/notification-refs';
import { assertSmsCanTurnOn } from './sms-settings';

/**
 * Settings → My notifications (D-180 §4): a manager's own low-stock emails for this company, on
 * (immediately) or off, and since S1 their texts (§12), on or off. Class `account`, so it works in
 * every access mode. Any member (`view_own_notifications`, D-202) for texts; the emails stay
 * managers' (employees get none). Turning texts on needs the switch, the plan, a manager or a
 * chosen employee, a verified number with consent, and no STOP. An explicit Off is stored even
 * when nothing was set, so "No thanks" is remembered. Audited without any address or number.
 */
export async function updateNotificationSettings(
  context: CompanyContext,
  input: {
    stockAlerts?: StockAlertChoice | undefined;
    smsStockAlerts?: SmsStockAlertChoice | undefined;
    requestId: string;
  },
  deps: { clock: Clock },
): Promise<{ stockAlerts: StockAlertChoice; smsStockAlerts?: SmsStockAlertChoice }> {
  const nowMs = deps.clock.now().getTime();
  return db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const ref = settingsRef(context.uid, context.companyId);
    const current = notificationSettingsDocSchema.safeParse((await tx.get(ref)).data());
    if (input.stockAlerts !== undefined && context.role !== 'manager') {
      throw new AppError('PERMISSION_DENIED', 'emails_are_managers');
    }
    if (input.smsStockAlerts === 'on') await assertSmsCanTurnOn(tx, context);
    const before = current.success ? current.data.email.stockAlerts : 'immediate';
    const smsBefore = current.success ? (current.data.sms?.stockAlerts ?? 'off') : 'off';
    const email = input.stockAlerts ?? before;
    const sms = input.smsStockAlerts ?? smsBefore;
    const result = {
      stockAlerts: email,
      ...(input.smsStockAlerts === undefined ? {} : { smsStockAlerts: sms }),
    };
    const smsStored = current.success ? current.data.sms?.stockAlerts : undefined;
    const smsUnchanged = input.smsStockAlerts === undefined || smsStored === sms;
    if (current.success && email === before && smsUnchanged) return result;
    tx.set(ref, {
      email: { stockAlerts: email },
      ...(sms === 'on' || smsStored !== undefined || input.smsStockAlerts !== undefined
        ? { sms: { stockAlerts: sms } }
        : {}),
      updatedAt: Timestamp.fromMillis(nowMs),
      version: current.success ? current.data.version + 1 : 1,
    });
    if (input.stockAlerts !== undefined && (email !== before || !current.success)) {
      writeAudit(tx, context, {
        action: 'notifications.settings_updated',
        summary:
          email === 'off'
            ? 'Turned off low-stock emails for themselves'
            : 'Turned on low-stock emails for themselves',
        targetType: 'member',
        targetId: context.uid,
        metadata: { stockAlerts: email, before },
        requestId: input.requestId,
      });
    }
    if (sms !== smsBefore || (input.smsStockAlerts === 'off' && smsStored === undefined)) {
      writeAudit(tx, context, {
        action: 'notifications.settings_updated',
        summary:
          sms === 'off'
            ? 'Turned off low-stock texts for themselves'
            : 'Turned on low-stock texts for themselves',
        targetType: 'member',
        targetId: context.uid,
        metadata: { smsStockAlerts: sms, before: smsBefore },
        requestId: input.requestId,
      });
    }
    return result;
  });
}
