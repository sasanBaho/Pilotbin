import { z } from 'zod';

import { timestampSchema } from './common';
import { companyIdSchema } from './ids';
import { SMS_STOCK_ALERT_CHOICES } from './sms';

/**
 * Email notifications (D-180). Server-written except a person's own settings, which only the
 * `updateNotificationSettings` and `unsubscribeEmail` callables write.
 */

export const STOCK_ALERT_CHOICES = ['immediate', 'off'] as const;
export type StockAlertChoice = (typeof STOCK_ALERT_CHOICES)[number];

/** users/{uid}/notificationSettings/{companyId}: one person's choices for one company. */
export const notificationSettingsDocSchema = z.strictObject({
  email: z.strictObject({ stockAlerts: z.enum(STOCK_ALERT_CHOICES) }),
  /** Low-stock texts (D-180 §12, Premium): missing means off. On only with a verified number. */
  sms: z.strictObject({ stockAlerts: z.enum(SMS_STOCK_ALERT_CHOICES) }).optional(),
  updatedAt: timestampSchema,
  version: z.number().int().min(1),
});
export type NotificationSettingsDoc = z.infer<typeof notificationSettingsDocSchema>;

export const DELIVERY_STATUSES = ['pending', 'retrying', 'sent', 'failed', 'suppressed'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Why a delivery didn't send: a closed list, safe to log and store. */
export const DELIVERY_ERROR_CODES = [
  'cap_user',
  'cap_company',
  'cap_global',
  'no_verified_email',
  'email_bounced',
  'email_complained',
  'settings_off',
  'not_manager',
  'not_allowlisted',
  'company_inactive',
  'event_gone',
  'too_late',
  'provider_rejected',
  'provider_unavailable',
  'retries_exhausted',
  'bounced',
  // Texts (D-180 §12).
  'sms_unavailable',
  'not_on_plan',
  'no_phone',
  'sms_off',
  'sms_opted_out',
  'cap_sms_user',
  'cap_sms_company',
  'cap_sms_global',
  /** Twilio may or may not have taken it (a timeout): never retried, to never text twice. */
  'provider_unknown',
  // The company's texts (D-202).
  /** The company turned texts off after the delivery was made. */
  'sms_company_off',
  /** No longer someone the company's texts go to (not chosen any more, or not a manager). */
  'not_recipient',
  /** The item was archived or deleted: its name and quantity can't be texted. */
  'item_gone',
] as const;
export type DeliveryErrorCode = (typeof DELIVERY_ERROR_CODES)[number];

/**
 * companies/{cid}/notificationDeliveries/{id} (D-180 §5): one email or text (§12) to one person
 * about one event. No address, no number, no item name, no subject: it is built from the event when
 * it is sent. The ID
 * carries the 12-hour window, so a second alert about the same item in it is the same document.
 */
export const notificationDeliveryDocSchema = z.strictObject({
  eventId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  recipientUid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  channel: z.enum(['email', 'sms']),
  status: z.enum(DELIVERY_STATUSES),
  attempts: z.number().int().min(0).max(20),
  nextAttemptAt: timestampSchema,
  lastAttemptAt: timestampSchema.optional(),
  errorCode: z.enum(DELIVERY_ERROR_CODES).optional(),
  providerMessageId: z.string().max(200).optional(),
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
});
export type NotificationDeliveryDoc = z.infer<typeof notificationDeliveryDocSchema>;

/** notificationWebhookEvents/{svixId}: one Resend webhook delivery handled (30-day TTL). */
export const notificationWebhookEventDocSchema = z.strictObject({
  type: z.string().regex(/^[a-z_.]{1,60}$/),
  outcome: z.enum(['applied', 'ignored', 'unknown_delivery']),
  receivedAt: timestampSchema,
  expiresAt: timestampSchema,
});
export type NotificationWebhookEventDoc = z.infer<typeof notificationWebhookEventDocSchema>;

/**
 * platformConfig.notifications (D-180 §3): optional; without it (or with `enabled` not true)
 * nothing is sent. `emailAllowlist` (dev only): when set, only addresses equal to an entry or on
 * an `@domain` entry are sent to. The daily caps are rate limits (`rateLimits.alertEmails…`).
 */
export const notificationsConfigSchema = z.strictObject({
  enabled: z.boolean(),
  emailAllowlist: z.array(z.string().min(3).max(254)).max(50).optional(),
});
export type NotificationsConfig = z.infer<typeof notificationsConfigSchema>;

// Callables ------------------------------------------------------------------------------------

/** Either choice, or both: email (D-180 §4) and, since S1, texts. */
export const updateNotificationSettingsInputSchema = z
  .strictObject({
    companyId: companyIdSchema,
    stockAlerts: z.enum(STOCK_ALERT_CHOICES).optional(),
    smsStockAlerts: z.enum(SMS_STOCK_ALERT_CHOICES).optional(),
  })
  .refine((input) => input.stockAlerts !== undefined || input.smsStockAlerts !== undefined, {
    error: 'Nothing to change.',
  });
export type UpdateNotificationSettingsInput = z.input<typeof updateNotificationSettingsInputSchema>;
/** `smsStockAlerts` only when the call changed texts, so an older app's strict parse still passes. */
export const updateNotificationSettingsResultSchema = z.strictObject({
  stockAlerts: z.enum(STOCK_ALERT_CHOICES),
  smsStockAlerts: z.enum(SMS_STOCK_ALERT_CHOICES).optional(),
});

/** The unsubscribe link's token: opaque, bounded. */
export const unsubscribeTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{20,400}\.[A-Za-z0-9_-]{43}$/);
export const unsubscribeEmailInputSchema = z.strictObject({ token: unsubscribeTokenSchema });
export type UnsubscribeEmailInput = z.input<typeof unsubscribeEmailInputSchema>;
/** Never says whose account it was (D-180 §8): only that it worked. */
export const unsubscribeEmailResultSchema = z.strictObject({ done: z.literal(true) });
