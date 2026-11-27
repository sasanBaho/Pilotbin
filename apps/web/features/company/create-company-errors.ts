import {
  callableErrorCode,
  RATE_LIMITED_FALLBACK,
  rateLimitedMessage,
} from '../../lib/errors/callable-error';

/**
 * What the create-company screen does with a failed call. Every createCompany failure code maps
 * to one of these; anything else (network, timeout, App Check, unknown) is `retry`. Messages are
 * plain and never include the code, the server's wording, or anything about other accounts.
 */
export type CreateCompanyFailure =
  | { kind: 'limit' }
  /** The closed beta (D-169): this email may not create a company yet. */
  | { kind: 'closed' }
  | { kind: 'verify_email' }
  | { kind: 'sign_in' }
  | { kind: 'message'; text: string };

export const CREATE_COMPANY_MESSAGES = {
  retry:
    "We couldn't create your company. Check your connection and try again. Trying again won't create it twice.",
  invalid: 'Check the company name and try again.',
  noEmail: 'This account has no email address. Sign in with an email account to create a company.',
  rateLimited: RATE_LIMITED_FALLBACK,
  managersOnly: 'Only managers can create a company.',
} as const;

export { rateLimitedMessage };

export function createCompanyFailure(error: unknown): CreateCompanyFailure {
  switch (callableErrorCode(error)) {
    case 'COMPANY_LIMIT_REACHED':
      return { kind: 'limit' };
    case 'SIGN_UP_CLOSED':
      return { kind: 'closed' };
    case 'EMAIL_NOT_VERIFIED':
      return { kind: 'verify_email' };
    case 'UNAUTHENTICATED':
      return { kind: 'sign_in' };
    case 'INVALID_INPUT':
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.invalid };
    case 'EMAIL_REQUIRED':
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.noEmail };
    case 'RATE_LIMITED':
      return { kind: 'message', text: rateLimitedMessage(error) };
    // D-106: an employee-only person (the menu and the page hide it; this is the server's word).
    case 'PERMISSION_DENIED':
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.managersOnly };
    // Not returned by createCompany (company-scoped write codes, D-058/D-059, the member and
    // invite codes, D-067, the name and SKU codes, D-072, the reference-data, custom-field and
    // item codes, D-073–D-075, the stock codes, D-083, D-091, the restock codes, D-125, the
    // cost code, D-136, the import codes, D-143, the export codes, D-173, and the billing codes,
    // D-178); generic if seen.
    case 'ENTITLEMENT_READ_ONLY':
    case 'ENTITLEMENT_BLOCKED':
    case 'STALE_VERSION':
    case 'PLAN_LIMIT_EXCEEDED':
    case 'INVITE_INVALID':
    case 'INVITE_EMAIL_MISMATCH':
    case 'MEMBER_EXISTS':
    case 'MEMBER_NOT_FOUND':
    case 'LAST_MANAGER':
    case 'RECENT_SIGN_IN_REQUIRED':
    case 'NAME_TAKEN':
    case 'NAME_TAKEN_ARCHIVED':
    case 'SKU_TAKEN':
    case 'SKU_TAKEN_ARCHIVED':
    case 'ENTRY_NOT_FOUND':
    case 'ENTRY_LIMIT_REACHED':
    case 'FIELD_LIMIT_REACHED':
    case 'FIELD_IN_USE':
    case 'ENTRY_ARCHIVED':
    case 'UNIT_LIMIT_REACHED':
    case 'UNIT_CHANGE_NEEDS_CONFIRMATION':
    case 'ITEM_ARCHIVED':
    case 'STOCK_LEVELS_MANAGERS_ONLY':
    case 'NEGATIVE_STOCK_NOT_ALLOWED':
    case 'QUANTITY_CHANGED':
    case 'MOVEMENT_NOT_CORRECTABLE':
    case 'ALREADY_CORRECTED':
    case 'PHOTO_INVALID':
    case 'UPLOAD_EXPIRED':
    case 'CONFIRM_LIMIT_REACHED':
    case 'CONFIRM_TOO_MANY_ITEMS':
    case 'REQUEST_ALREADY_OPEN':
    case 'REQUEST_NOT_PENDING':
    case 'REQUEST_NOT_ORDERED':
    case 'FOLLOW_UP_TOO_SOON':
    case 'FOLLOW_UP_LIMIT_REACHED':
    case 'FOLLOW_UPS_OFF':
    case 'ITEM_ON_ORDER':
    case 'ARRIVAL_DATE_INVALID':
    case 'ARRIVAL_CHANGE_LIMIT_REACHED':
    case 'RECEIPT_LIMIT_REACHED':
    case 'DELIVERY_NOT_CORRECTABLE':
    case 'COST_HISTORY_FULL':
    case 'IMPORT_FILE_TYPE':
    case 'IMPORT_FILE_PROTECTED':
    case 'IMPORT_FILE_UNSAFE':
    case 'IMPORT_FILE_UNREADABLE':
    case 'IMPORT_FILE_TOO_LARGE':
    case 'IMPORT_TOO_MANY_ROWS':
    case 'IMPORT_TOO_MANY_COLUMNS':
    case 'IMPORT_IN_PROGRESS':
    case 'IMPORT_NOT_READY':
    case 'IMPORT_EXPIRED':
    case 'IMPORT_MAPPING_INVALID':
    case 'TEMPLATE_LIMIT_REACHED':
    case 'SITE_FORMS_OFF':
    case 'EXPORT_HISTORY_TOO_LARGE':
    case 'EXPORT_TOO_LARGE':
    case 'EXPORT_TIMEOUT':
    case 'BILLING_UNAVAILABLE':
    case 'ALREADY_SUBSCRIBED':
    case 'CHECKOUT_IN_PROGRESS':
    case 'NO_BILLING_ACCOUNT':
    case 'COMPANY_DEACTIVATED':
    case 'SMS_UNAVAILABLE':
    case 'SMS_NOT_ON_PLAN':
    case 'SMS_OPTED_OUT':
    case 'SMS_CODE_INVALID':
    case 'SMS_NO_PHONE':
    case 'SMS_SEND_FAILED':
    case 'SMS_NOT_CHOSEN':
    case 'INTERNAL':
    case null:
      return { kind: 'message', text: CREATE_COMPANY_MESSAGES.retry };
  }
}
