/**
 * Who runs Pilotbin (D-174, D-186): the legal pages, the contact page and the alert emails' footer
 * (CASL identification, D-180 §8) all read these, so each is a one-line edit.
 */

/**
 * The operator's legal name (D-193): the Ontario corporation that runs Pilotbin (OCN 1000750296),
 * which has registered the business name "Pilotbin". The legal pages read "<name>, operating as
 * Pilotbin", and the alert emails' footer names it. It was a placeholder until 2026-11-14 (D-186);
 * the predeploy checks still refuse any `pilotbin-prod` build that shows the placeholder
 * (`scripts/lib/operator-final.mjs`).
 */
export const OPERATOR_LEGAL_NAME = '1000750296 Ontario Incorporated';

/** The marker that only the placeholder carried; the predeploy checks look for it. */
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
