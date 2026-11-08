import { z } from 'zod';

import { timestampSchema } from './common';
import { SITE_EMAIL_MAX } from './site-forms';

/**
 * betaAllowlist/{sha256 of the email key} (D-169): who may create a company while
 * `featureFlags.companyCreation` is off (the closed beta). Server-only; the owner adds and removes
 * entries with the beta-access operator command. The ID is keyed like the site's waitlist
 * (`siteEmailKey`, then SHA-256), so one entry covers the address however it is typed.
 */
export const betaAllowlistDocSchema = z.strictObject({
  email: z.string().min(3).max(SITE_EMAIL_MAX),
  addedAt: timestampSchema,
  /** The operator's verified email, or `emulator`. */
  addedBy: z.string().min(1).max(SITE_EMAIL_MAX),
});
export type BetaAllowlistDoc = z.infer<typeof betaAllowlistDocSchema>;

/** The feature flag that opens company creation to everyone (D-169). */
export const COMPANY_CREATION_FLAG = 'companyCreation';
