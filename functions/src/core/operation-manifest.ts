import type { Capability, OperationClass } from '@pilotbin/shared';

export interface OperationSpec {
  operationClass: OperationClass;
  auth: 'public' | 'required';
  /**
   * Company-scoped operations: the wrapper runs `withCompanyContext` for the input's `companyId`
   * and requires this capability from the caller's role in that company (D-047).
   */
  company?: { capability: Capability };
}

export type OperationManifest = Record<string, OperationSpec>;

/**
 * Every callable, its entitlement class (ARCHITECTURE §7.3), whether it needs a signed-in
 * caller, and whether it is company-scoped (D-032, D-047). `defineCallable` reads from here, and
 * a test fails if `src/index.ts` exports a callable that is missing (or lists one that is not
 * exported).
 */
export const OPERATION_MANIFEST = {
  /** Health check proving packages/shared is bundled (Spike A); touches no data. */
  ping: { operationClass: 'account', auth: 'public' },
  /** Creates/refreshes the caller's own users/{uid} (D-033). */
  ensureProfile: { operationClass: 'account', auth: 'required' },
  /** Creates a company with its trial; verified email required (D-034–D-036, D-048). */
  createCompany: { operationClass: 'account', auth: 'required' },
  /** Edits the company profile (name, time zone, phone, address); managers only (D-058). */
  updateCompany: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_settings' },
  },
  /** Invites by email; returns the token once (D-063, D-067). */
  inviteMember: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /** Kills a pending invite. `account`: only reduces access, so it works in every mode (D-067). */
  revokeInvite: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /** Joins a company with an invite token. Not company-scoped: the caller is not a member yet. */
  acceptInvite: { operationClass: 'account', auth: 'required' },
  /** Promotes or demotes; recent sign-in and the last-manager rule (D-064, D-067). */
  updateMemberRole: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /** Removes another member. `account`: only reduces access (D-067). */
  removeMember: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'manage_members' },
  },
  /** The caller leaves the company; managers only (D-102), every access mode (D-067). */
  leaveCompany: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'leave_company' },
  },
  /** Deactivate the company: read-only for everyone, off the company list (D-120). */
  deactivateCompany: {
    operationClass: 'lifecycle',
    auth: 'required',
    company: { capability: 'deactivate_company' },
  },
  /** Reactivate it; refused while an operator has suspended it (D-120). */
  reactivateCompany: {
    operationClass: 'lifecycle',
    auth: 'required',
    company: { capability: 'deactivate_company' },
  },
  /** Units, negative stock, follow-up timing; managers only (D-067). */
  updateCompanySettings: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_settings' },
  },
  /** Access mode, trial banner; plan limits and usage for managers (D-065, D-067). */
  getEntitlement: {
    operationClass: 'billing',
    auth: 'required',
    company: { capability: 'view_inventory' },
  },
  /**
   * Adds a category (any member, D-077), or a supplier or location (managers: the service
   * checks manage_catalog by kind); idempotent per requestId (D-072, D-073).
   */
  createReferenceEntry: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'create_categories' },
  },
  /** Renames, or edits supplier contact details and notes (D-073). */
  updateReferenceEntry: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /** Archives (there is no delete, FR-REF-04); the name stays reserved (D-072). */
  archiveReferenceEntry: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /** Brings an archived entry back (D-072, D-073). */
  restoreReferenceEntry: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /**
   * Adds a custom field (25 active, 100 in all); idempotent per requestId (D-072, D-074).
   * Managers, and employees while "Add custom fields" is on (D-131, D-135); a required field is
   * managers only (D-134).
   */
  createCustomField: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'create_custom_fields' },
  },
  /** Label, "required", select options; the type never changes (D-072, D-074). */
  updateCustomField: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /** Archives a field; items keep its values (D-072). */
  archiveCustomField: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /** Brings an archived field and its values back; refused at 25 active (D-074). */
  restoreCustomField: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /** Deletes a field no item has a value for, archived items included (D-210). */
  deleteCustomField: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /**
   * Item + initial movement + itemCount + SKU guard + "Other" unit, one transaction (D-075).
   * Managers, and employees while "Add items" is on (D-077, D-135); a minimum or reorder level
   * needs configure_stock_levels ("Set low-stock levels" for employees, D-131, D-135).
   */
  createItem: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'create_items' },
  },
  /**
   * Item details (never quantity); unit change after recorded stock needs confirming. Managers,
   * and employees while "Edit item details" is on, for details only (D-135 §3).
   */
  updateItem: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'edit_item_details' },
  },
  /** Archives; itemCount − 1; the SKU stays reserved (D-072, D-075). */
  archiveItem: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /** Restores within maxItems; re-checks the SKU guard (D-072, D-075). */
  restoreItem: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_catalog' },
  },
  /**
   * Used, Add stock, Set counted quantity: quantity + movement (+ the low-stock event), one
   * transaction; every member (FR-STK-06, D-083).
   */
  adjustStock: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'adjust_stock' },
  },
  /** A compensating movement for a recorded change; the note is required (D-091). */
  correctMovement: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'correct_movements' },
  },
  /**
   * "Please confirm quantity" (D-093, D-109): managers send and cancel, in a company that may
   * write; every member answers through adjustStock.
   */
  sendConfirmRequest: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'request_confirmations' },
  },
  cancelConfirmRequest: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'request_confirmations' },
  },
  /**
   * Restock, slice 1 (Phase 6, D-125): every member reports low stock and follows up on any
   * pending report (the shared throttle); the reporter or a manager withdraws one; managers decide
   * not to order. Each counts against its own per-user hourly limit.
   */
  reportLowStock: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'report_low_stock' },
  },
  sendFollowUp: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'send_follow_up' },
  },
  cancelPurchaseRequest: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'cancel_own_request' },
  },
  rejectPurchaseRequest: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_purchasing' },
  },
  /**
   * Restock, slice 2 (D-125): managers order (one or many, or an item nobody reported) and change
   * arrival dates; every member receives deliveries.
   */
  markOrdered: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_purchasing' },
  },
  updateExpectedArrival: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_purchasing' },
  },
  /** A delivery; managers, and employees while "Receive deliveries" is on (D-125, D-135). */
  receiveItem: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'receive_items' },
  },
  /**
   * Item photos (D-094): every member, on an active item. An intent pre-authorizes one upload of
   * two files (D-023); attach checks, strips and stores them; remove deletes them.
   */
  createUploadIntent: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_item_photos' },
  },
  attachItemPhoto: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_item_photos' },
  },
  removeItemPhoto: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'manage_item_photos' },
  },
  /**
   * Import (D-133 §4, §9; slice 3, D-143): managers only, every step `write`. A job with its
   * upload intent and the company's import lock; the file's read and check; cancel.
   */
  createImportJob: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  startParse: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  cancelImport: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  /**
   * Import, slice 4 (D-133 §5.3, §6, §9; D-144): the preview (no item is written), the problem
   * report (class `read`: a read-only company can still download it), and saved mappings.
   */
  runPreview: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  /**
   * Export (D-173): the company's items, and stock history when asked, as an .xlsx returned in the
   * answer; nothing stored. Managers only (`export_data`, never switchable). Class `export`: works
   * read-only (trial ended, deactivated) and blocked (U-006).
   */
  /** Stripe Checkout for a paid plan (D-178): managers; recent sign-in; read-only companies too. */
  createCheckoutSession: {
    operationClass: 'billing',
    auth: 'required',
    company: { capability: 'manage_billing' },
  },
  /** Stripe's customer portal: change plan, card, cancel, invoices (D-178). */
  createPortalSession: {
    operationClass: 'billing',
    auth: 'required',
    company: { capability: 'manage_billing' },
  },
  /** The billing page's plans: limits from plans/*, prices from Stripe (D-178). */
  getBillingPlans: {
    operationClass: 'billing',
    auth: 'required',
    company: { capability: 'manage_billing' },
  },
  exportData: {
    operationClass: 'export',
    auth: 'required',
    company: { capability: 'export_data' },
  },
  downloadImportReport: {
    operationClass: 'read',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  saveImportTemplate: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  deleteImportTemplate: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  /**
   * Import, slice 5 (D-133 §7, D-153): the commit and its resume. The chunk task itself is not a
   * callable (TASK_FUNCTIONS): only its Cloud Tasks queue invokes it.
   */
  commitImport: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  resumeImport: {
    operationClass: 'write',
    auth: 'required',
    company: { capability: 'import_data' },
  },
  /**
   * The marketing site's forms (docs/design/marketing-site.md §4): the only public callables that
   * write, with limited-use App Check tokens, an IP-hash limit and a project-wide ceiling.
   */
  joinWaitlist: { operationClass: 'account', auth: 'public' },
  /**
   * Settings → My notifications (D-180 §4): a manager's own email choice, on the managers' Settings
   * page (employees get no alert emails yet); every access mode.
   */
  /**
   * A person's own alert choices (D-180 §4). Any member since D-202 (a chosen employee turns their
   * texts on or off); the service keeps the email choice to managers.
   */
  updateNotificationSettings: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'view_own_notifications' },
  },
  /**
   * Texts (D-180 §12, slice S1): a person's own number, code and consent; every access mode, like
   * the email choice. Any member since D-202: an employee may add a number only while chosen
   * (the service checks, SMS_NOT_CHOSEN); seeing the status and removing the number, always.
   */
  getSmsStatus: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'view_own_notifications' },
  },
  startSmsVerification: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'view_own_notifications' },
  },
  confirmSmsVerification: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'view_own_notifications' },
  },
  removeSmsPhone: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'view_own_notifications' },
  },
  /**
   * The company's texts (D-202): on or off and who gets them. Managers; `account`, so turning
   * them off or taking someone off works read-only. An expansion re-checks `write` in the service.
   */
  getSmsAlertSettings: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'manage_settings' },
  },
  updateSmsAlertSettings: {
    operationClass: 'account',
    auth: 'required',
    company: { capability: 'manage_settings' },
  },
  /** The alert email's unsubscribe link (D-180 §8): public, the HMAC token is the proof. */
  unsubscribeEmail: { operationClass: 'account', auth: 'public' },
  sendContactMessage: { operationClass: 'account', auth: 'public' },
  /** The marketing site's Book page (D-203): public, like the other two site forms. */
  requestBooking: { operationClass: 'account', auth: 'public' },
} as const satisfies OperationManifest;

export type OperationName = keyof typeof OPERATION_MANIFEST;
