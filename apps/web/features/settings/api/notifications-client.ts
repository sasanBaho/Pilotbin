import {
  confirmSmsVerificationInputSchema,
  confirmSmsVerificationResultSchema,
  getSmsStatusInputSchema,
  getSmsStatusResultSchema,
  removeSmsPhoneInputSchema,
  removeSmsPhoneResultSchema,
  SMS_CONSENT_VERSION,
  startSmsVerificationInputSchema,
  startSmsVerificationResultSchema,
  updateNotificationSettingsInputSchema,
  updateNotificationSettingsResultSchema,
  type CompanyId,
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

// Texts (D-180 §12, slice S1): the manager's own number, code and consent.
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
