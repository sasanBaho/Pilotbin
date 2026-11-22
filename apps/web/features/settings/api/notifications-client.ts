import {
  confirmSmsVerificationInputSchema,
  confirmSmsVerificationResultSchema,
  getSmsAlertSettingsInputSchema,
  getSmsAlertSettingsResultSchema,
  getSmsStatusInputSchema,
  getSmsStatusResultSchema,
  removeSmsPhoneInputSchema,
  removeSmsPhoneResultSchema,
  SMS_CONSENT_VERSION,
  startSmsVerificationInputSchema,
  startSmsVerificationResultSchema,
  updateNotificationSettingsInputSchema,
  updateNotificationSettingsResultSchema,
  updateSmsAlertSettingsInputSchema,
  updateSmsAlertSettingsResultSchema,
  type CompanyId,
  type SmsAlertMode,
  type SmsStockAlertChoice,
  type StockAlertChoice,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** Settings → My notifications (D-180 §4): the manager's own low-stock emails for this company. */
export const updateNotificationSettings = (companyId: CompanyId, stockAlerts: StockAlertChoice) =>
  invoke(
    'updateNotificationSettings',
    updateNotificationSettingsInputSchema,
    updateNotificationSettingsResultSchema,
    { companyId, stockAlerts },
  );

// Texts (D-180 §12, slice S1; D-202): the person's own number, code and consent.
export const getSmsStatus = (companyId: CompanyId) =>
  invoke('getSmsStatus', getSmsStatusInputSchema, getSmsStatusResultSchema, { companyId });

export const startSmsVerification = (companyId: CompanyId, phone: string) =>
  invoke(
    'startSmsVerification',
    startSmsVerificationInputSchema,
    startSmsVerificationResultSchema,
    { companyId, phone },
  );

export const confirmSmsVerification = (companyId: CompanyId, code: string) =>
  invoke(
    'confirmSmsVerification',
    confirmSmsVerificationInputSchema,
    confirmSmsVerificationResultSchema,
    { companyId, code, consentVersion: SMS_CONSENT_VERSION },
  );

export const setSmsAlerts = (companyId: CompanyId, smsStockAlerts: SmsStockAlertChoice) =>
  invoke(
    'updateNotificationSettings',
    updateNotificationSettingsInputSchema,
    updateNotificationSettingsResultSchema,
    { companyId, smsStockAlerts },
  );

export const removeSmsPhone = (companyId: CompanyId) =>
  invoke('removeSmsPhone', removeSmsPhoneInputSchema, removeSmsPhoneResultSchema, { companyId });

// The company's texts (D-202): managers, Settings → Notifications.
export const getSmsAlertSettings = (companyId: CompanyId) =>
  invoke('getSmsAlertSettings', getSmsAlertSettingsInputSchema, getSmsAlertSettingsResultSchema, {
    companyId,
  });

export const updateSmsAlertSettings = (
  companyId: CompanyId,
  choice: { enabled: boolean; mode: SmsAlertMode; recipients: string[] },
) =>
  invoke(
    'updateSmsAlertSettings',
    updateSmsAlertSettingsInputSchema,
    updateSmsAlertSettingsResultSchema,
    { companyId, ...choice },
  );
