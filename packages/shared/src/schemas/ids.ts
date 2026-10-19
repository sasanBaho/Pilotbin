import { z } from 'zod';

/**
 * Company IDs are the first 128 bits of SHA-256(`uid|requestId`) as lowercase hex (D-034).
 * Anything else, e.g. from a URL, is rejected before it reaches Firestore.
 */
export const COMPANY_ID_PATTERN = /^[0-9a-f]{32}$/;

export const companyIdSchema = z.string().regex(COMPANY_ID_PATTERN);

export type CompanyId = z.infer<typeof companyIdSchema>;

export function isCompanyId(value: unknown): value is CompanyId {
  return companyIdSchema.safeParse(value).success;
}
