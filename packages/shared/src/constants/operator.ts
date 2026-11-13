/**
 * Who runs Pilotbin (D-174, D-186): the legal pages, the contact page and the alert emails' footer
 * (CASL identification, D-180 §8) all read these, so each is a one-line edit.
 */

/**
 * The operator's legal name. **A placeholder until the owner confirms it (D-186):** the legal
 * pages and the alert emails show it as written, and the predeploy checks refuse to send either to
 * `pilotbin-prod` while it is still the placeholder (`scripts/lib/operator-final.mjs`).
 */
export const OPERATOR_LEGAL_NAME = '[LEGAL OPERATOR NAME]';

/** The marker that only a placeholder carries; the predeploy checks look for it. */
export const OPERATOR_PLACEHOLDER_MARK = '[LEGAL OPERATOR NAME';

/**
 * The operator's address, as published. **"Ontario, Canada" until a real mailing address exists
 * (owner, D-186: no PO box);** a real address replaces it here, nowhere else. Never a home
 * address. No waitlist or launch marketing email is sent until it is a full mailing address
 * (D-186).
 */
export const OPERATOR_ADDRESS = 'Ontario, Canada';

export const OPERATOR = Object.freeze({
  business: 'Pilotbin',
  legalName: OPERATOR_LEGAL_NAME,
  address: OPERATOR_ADDRESS,
  privacyEmail: 'privacy@pilotbin.com',
  supportEmail: 'support@pilotbin.com',
});
