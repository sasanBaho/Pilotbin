import { createHash } from 'node:crypto';

import { siteEmailKey } from '@pilotbin/shared';

/**
 * betaAllowlist/{sha256 of the email key} (D-169), keyed as the site's waitlist is, so one entry
 * covers the address however it is typed. Its own module so the beta-access operator command uses
 * it without the functions runtime.
 */
export function betaAllowlistDocId(email: string): string {
  return createHash('sha256').update(siteEmailKey(email)).digest('hex');
}
