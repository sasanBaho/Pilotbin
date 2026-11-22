import { isCompanyId, type CompanyId } from '@pilotbin/shared';

/**
 * The only place that knows the company URL shape (D-042): `/c/<page>/?company=<id>`.
 * Every company link and every read of the company from the URL goes through here, so the
 * shape can change in one place. A lint rule forbids `/c/...` literals elsewhere in apps/web.
 */
export const COMPANY_QUERY_PARAM = 'company';

const COMPANY_PAGES = {
  items: '/c/items/',
  item: '/c/items/item/',
  newItem: '/c/items/new/',
  editItem: '/c/items/edit/',
  /** The open confirm requests meant for this member (D-093, D-111): from the banner. */
  toConfirm: '/c/items/confirm/',
  /** Items → Restock (D-128): low-stock reports, orders and what closed, for every member. */
  restock: '/c/items/restock/',
  /** Items → Import (D-159), managers: Past imports and Import items. */
  imports: '/c/items/import/',
  /** One import, at whatever step it is (`?job=…`, D-159). */
  importJob: '/c/items/import/job/',
  /** Items → Print labels (D-179), managers: QR labels as a PDF; `?item=…` preselects one. */
  labels: '/c/items/labels/',
  /** Scan (D-179 §9), every member: a label read with the camera opens its item. */
  scan: '/c/scan/',
  dashboard: '/c/dashboard/',
  /** Billing (D-178), managers: the plan, Subscribe and Manage billing. */
  billing: '/c/billing/',
  members: '/c/members/',
  catalog: '/c/catalog/',
  settings: '/c/settings/',
  activity: '/c/activity/',
  /** A person's own low-stock texts (D-202): every member; employees add a number when chosen. */
  textAlerts: '/c/text-alerts/',
} as const;

export type CompanyPage = keyof typeof COMPANY_PAGES;

/** Where a company opens, for every role: Home, the dashboard (D-117; was Items, D-079). */
export const COMPANY_HOME: CompanyPage = 'dashboard';

/** `extra` adds page parameters (an item ID, list filters); it can't replace the company. */
export function companyHref(
  companyId: CompanyId,
  page: CompanyPage,
  extra: Record<string, string> = {},
): string {
  if (!isCompanyId(companyId)) {
    // Links are built from trusted state (membership docs), so this is a programming error.
    throw new Error('companyHref called with an invalid company ID');
  }
  const query = new URLSearchParams(extra);
  query.set(COMPANY_QUERY_PARAM, companyId);
  return `${COMPANY_PAGES[page]}?${query.toString()}`;
}

/** Whether `pathname` is the given company page (for the shell's navigation, D-068). */
export function isCompanyPage(pathname: string | null, page: CompanyPage): boolean {
  if (pathname === null) return false;
  const path = COMPANY_PAGES[page];
  return pathname === path || pathname === path.slice(0, -1);
}

/** Whether `pathname` is the page or below it (the items section's nav entry, D-079). */
export function isWithinCompanyPage(pathname: string | null, page: CompanyPage): boolean {
  if (pathname === null) return false;
  const path = COMPANY_PAGES[page];
  return pathname.startsWith(path) || pathname === path.slice(0, -1);
}

/**
 * Reads the company ID from the URL. The query string is untrusted input: anything other than
 * exactly one well-formed ID (missing, repeated, malformed) yields null.
 */
export function readCompanyId(search: Pick<URLSearchParams, 'getAll'>): CompanyId | null {
  const values = search.getAll(COMPANY_QUERY_PARAM);
  if (values.length !== 1) return null;
  const [value] = values;
  return isCompanyId(value) ? value : null;
}
