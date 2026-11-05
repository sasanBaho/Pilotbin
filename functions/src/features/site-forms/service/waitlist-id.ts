import { createHash } from 'node:crypto';

import { siteEmailKey } from '@pilotbin/shared';

/**
 * siteWaitlist/{sha256 of the email key}: one entry per address, however it was typed. Its own
 * module so the operator script (export-site-forms.mjs) uses it without the functions runtime.
 */
export function waitlistDocId(email: string): string {
  return createHash('sha256').update(siteEmailKey(email)).digest('hex');
}
