/**
 * Text a spreadsheet might run as a formula (SECURITY §6.5, FR-LIFE-05): it starts with `=`, `+`,
 * `-`, `@`, a tab or a carriage return. A CSV gets a `'` in front of it (`neutralizeCell`); the
 * xlsx export keeps the text as it is and gives its cell Excel's quote prefix instead, so the
 * value comes back unchanged through Import (D-173).
 */
export function startsLikeFormula(text: string): boolean {
  return /^[=+\-@\t\r]/.test(text);
}
