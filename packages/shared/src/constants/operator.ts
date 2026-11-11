/**
 * Who sends Pilotbin's emails (CASL identification, D-180 §8). **The mailing address is not final:
 * this placeholder is the one place it lives**, so the PO box is a one-line edit. Never a home
 * address (owner, 2026-11-10).
 */
export const OPERATOR_MAILING_ADDRESS = '[PO BOX ADDRESS TO BE CONFIRMED]';

export const OPERATOR = Object.freeze({
  business: 'Pilotbin',
  operatedBy: 'Sasan Baho',
  region: 'Ontario, Canada',
  mailingAddress: OPERATOR_MAILING_ADDRESS,
  privacyEmail: 'privacy@pilotbin.com',
  supportEmail: 'support@pilotbin.com',
});
