import { IMPORT_REFUSAL_CODES } from './import-codes';

/**
 * Stable, machine-readable error codes sent as the HttpsError message. The UI maps codes to
 * user messages; codes never carry internals or reveal other tenants (AI guide §3 "Errors").
 */
export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'INVALID_INPUT',
  'PERMISSION_DENIED',
  'EMAIL_REQUIRED',
  'EMAIL_NOT_VERIFIED',
  'COMPANY_LIMIT_REACHED',
  'RATE_LIMITED',
  /** A write in a read-only company (expired trial, D-059). */
  'ENTITLEMENT_READ_ONLY',
  /** Any non-account operation in a blocked (suspended) company (D-059). */
  'ENTITLEMENT_BLOCKED',
  /** A plan limit (or a subscription override of it) would be exceeded (D-061). */
  'PLAN_LIMIT_EXCEEDED',
  /**
   * acceptInvite (D-067): one answer for an unknown company or invite, a wrong token, and an
   * invite that is no longer pending, expired, or in a blocked or deleted company.
   */
  'INVITE_INVALID',
  /** acceptInvite with a valid token, signed in with a different email than invited (D-067). */
  'INVITE_EMAIL_MISMATCH',
  /** inviteMember for an email that already belongs to an active member (D-067). */
  'MEMBER_EXISTS',
  /** A member operation on a uid that is not a member of the company (D-067). */
  'MEMBER_NOT_FOUND',
  /** The company must keep at least one active manager (PRODUCT_SPEC §2, D-067). */
  'LAST_MANAGER',
  /** The ID token's auth_time is too old for a sensitive member action (D-064). */
  'RECENT_SIGN_IN_REQUIRED',
  /** Optimistic concurrency: the document changed since the caller read it (D-058). */
  'STALE_VERSION',
  /** A category, supplier or location name is already used by an active entry (D-072). */
  'NAME_TAKEN',
  /** ...by an archived entry, which still reserves it (D-072). */
  'NAME_TAKEN_ARCHIVED',
  /** An item SKU is already used by an active item (FR-INV-04, D-072). */
  'SKU_TAKEN',
  /** ...by an archived item, which still reserves it (D-072). */
  'SKU_TAKEN_ARCHIVED',
  /** A category, supplier or location ID that is not in the company (D-073). */
  'ENTRY_NOT_FOUND',
  /** A company already has the most categories, suppliers or locations of one kind (D-073). */
  'ENTRY_LIMIT_REACHED',
  /** A company already has the most active custom fields (25, D-074). */
  'FIELD_LIMIT_REACHED',
  /** A custom field some item (archived included) still has a value for can't be deleted (D-210). */
  'FIELD_IN_USE',
  /** A category, supplier or location picked for an item is archived (D-075). */
  'ENTRY_ARCHIVED',
  /** "Other" would add a unit to a company that already has 100 (D-049, D-071). */
  'UNIT_LIMIT_REACHED',
  /** Changing the unit of an item with recorded stock needs confirmUnitChange (FR-INV-09). */
  'UNIT_CHANGE_NEEDS_CONFIRMATION',
  /** updateItem on an archived item: restore it first (D-075). */
  'ITEM_ARCHIVED',
  /** createItem with a minimum or reorder level by someone without configure_stock_levels (D-077). */
  'STOCK_LEVELS_MANAGERS_ONLY',
  /** adjustStock would take the quantity below 0 while negative stock is off (FR-STK-05, D-083). */
  'NEGATIVE_STOCK_NOT_ALLOWED',
  /** A count whose expected quantity no longer matches: someone changed it meanwhile (D-083). */
  'QUANTITY_CHANGED',
  /** correctMovement on an import or a correction (D-091); a delivery has its own code (D-125). */
  'MOVEMENT_NOT_CORRECTABLE',
  /** correctMovement on a movement that already has its one correction (D-091). */
  'ALREADY_CORRECTED',
  /** A photo upload that isn't a JPEG within the limits, or whose files are missing (D-094). */
  'PHOTO_INVALID',
  /** A photo upload past its time, or already used for another photo (D-094). */
  'UPLOAD_EXPIRED',
  /** sendConfirmRequest while the company already has 20 open requests (D-093, D-109). */
  'CONFIRM_LIMIT_REACHED',
  /** sendConfirmRequest for a category or location with more than 200 active items (D-109). */
  'CONFIRM_TOO_MANY_ITEMS',
  /**
   * reportLowStock on an item that already has an open low-stock report or order (FR-LOW-02,
   * D-125). Sent with `{ purchaseRequestId }`, the open one.
   */
  'REQUEST_ALREADY_OPEN',
  /** A restock action that needs a pending report, on one that isn't (D-125). */
  'REQUEST_NOT_PENDING',
  /** A restock action that needs an order, on a request that isn't ordered (D-125). */
  'REQUEST_NOT_ORDERED',
  /** sendFollowUp before it is allowed (FR-LOW-03). Sent with `{ availableAtMs }`. */
  'FOLLOW_UP_TOO_SOON',
  /** sendFollowUp past the company's follow-ups per report (FR-LOW-03, D-070). */
  'FOLLOW_UP_LIMIT_REACHED',
  /** sendFollowUp while the company allows none (`maxPerRequest: 0`). */
  'FOLLOW_UPS_OFF',
  /** archiveItem on an item that is on order: receive or cancel the order first (D-125). */
  'ITEM_ON_ORDER',
  /** An arrival date before today or more than 365 days ahead, in the company's zone (D-125). */
  'ARRIVAL_DATE_INVALID',
  /** An 11th arrival-date change on one order (D-125). */
  'ARRIVAL_CHANGE_LIMIT_REACHED',
  /** A partial 20th delivery: the 20th must complete or close the order (D-125). */
  'RECEIPT_LIMIT_REACHED',
  /** correctMovement on a delivery: "use Update to fix the quantity" (D-125). */
  'DELIVERY_NOT_CORRECTABLE',
  /** An item's 501st unit-cost change (D-136): its history is full. */
  'COST_HISTORY_FULL',
  /**
   * Import refusals (D-133 §13), thrown from slice 3 on (D-143), with their messages in
   * `importRefusalMessage`. IMPORT_IN_PROGRESS is sent with `{ jobId }`, the open import.
   */
  ...IMPORT_REFUSAL_CODES,
  /** The marketing site's forms while `featureFlags.siteForms` is off (marketing-site.md §4). */
  'SITE_FORMS_OFF',
  /**
   * createCompany in the closed beta (D-169): `featureFlags.companyCreation` is not true and the
   * caller's verified email is not on the beta allowlist.
   */
  'SIGN_UP_CLOSED',
  /**
   * exportData (D-173): the chosen period holds more stock changes than a file may (70,000).
   * Sent with `{ historyRows }`, how many it holds, so the dialog can say so.
   */
  'EXPORT_HISTORY_TOO_LARGE',
  /** exportData: the built file is over 10 MB. */
  'EXPORT_TOO_LARGE',
  /** exportData: reading and building took longer than its budget. */
  'EXPORT_TIMEOUT',
  /** Billing (D-178): Checkout isn't switched on (`featureFlags.billingCheckout`). */
  'BILLING_UNAVAILABLE',
  /** createCheckoutSession for a company already paying: Manage billing instead. */
  'ALREADY_SUBSCRIBED',
  /** Another manager's Checkout for the company is still open; sent with `{ expiresAt }`. */
  'CHECKOUT_IN_PROGRESS',
  /** createPortalSession before the company has a Stripe customer. */
  'NO_BILLING_ACCOUNT',
  /** Subscribing while the company is deactivated: reactivate it first. */
  'COMPANY_DEACTIVATED',
  /** Texts (D-180 §12): switched off (`featureFlags.smsAlerts`) or no sending number set. */
  'SMS_UNAVAILABLE',
  /** Texts are a Premium feature (`plans/{planId}.features.smsAlerts`). */
  'SMS_NOT_ON_PLAN',
  /** The number replied STOP: texts to it are off until it replies START. */
  'SMS_OPTED_OUT',
  /** A wrong, expired or used-up verification code. */
  'SMS_CODE_INVALID',
  /** Turning texts on without a verified number and consent. */
  'SMS_NO_PHONE',
  /** The verification text couldn't be sent (a refused number, or Twilio unavailable). */
  'SMS_SEND_FAILED',
  /** D-202: an employee may set up texts only while the company has chosen them to get them. */
  'SMS_NOT_CHOSEN',
  'INTERNAL',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}
