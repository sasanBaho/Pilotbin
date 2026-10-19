import { isCompanyId, type CompanyId } from '@pilotbin/shared';

/**
 * The only place that knows the company URL shape (D-042): `/c/<page>/?company=<id>`.
 * Every company link and every read of the company from the URL goes through here, so the
 * shape can change in one place. A lint rule forbids `/c/...` literals elsewhere in apps/web.
 */
export const COMPANY_QUERY_PARAM = 'company';

const COMPANY_PAGES = {
  dashboard: '/c/dashboard/',
} as const;

export type CompanyPage = keyof typeof COMPANY_PAGES;

export function companyHref(companyId: CompanyId, page: CompanyPage): string {
  if (!isCompanyId(companyId)) {
    // Links are built from trusted state (membership docs), so this is a programming error.
    throw new Error('companyHref called with an invalid company ID');
  }
  const query = new URLSearchParams({ [COMPANY_QUERY_PARAM]: companyId });
  return `${COMPANY_PAGES[page]}?${query.toString()}`;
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
