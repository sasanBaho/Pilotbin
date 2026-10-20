import { createHmac } from 'node:crypto';

/**
 * Trial use is recorded per verified email and per uid (D-057), as keyed hashes only: the
 * email never leaves this function in plain form, and without the server-side key a claim ID
 * cannot be linked back to an address.
 */

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/**
 * The form two addresses share when they reach the same inbox (D-057):
 *   - NFKC, trimmed, lower-case;
 *   - a `+tag` in the local part is removed for every domain;
 *   - for Gmail (gmail.com, googlemail.com → gmail.com) dots in the local part are removed.
 */
export function normalizeEmailForTrial(email: string): string {
  const value = email.normalize('NFKC').trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) throw new Error('Not an email address');
  let local = value.slice(0, at);
  let domain = value.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (GMAIL_DOMAINS.has(domain)) {
    domain = 'gmail.com';
    local = local.replaceAll('.', '');
  }
  return `${local}@${domain}`;
}

function hmac(key: string, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

export interface TrialClaimIds {
  email: string;
  uid: string;
}

/** Document IDs in trialClaims/ for this caller. The prefixes keep the two kinds apart. */
export function trialClaimIds(key: string, email: string, uid: string): TrialClaimIds {
  return {
    email: `v1_e_${hmac(key, `email:${normalizeEmailForTrial(email)}`)}`,
    uid: `v1_u_${hmac(key, `uid:${uid}`)}`,
  };
}
