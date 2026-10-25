/**
 * cloud-check-items' order-link lines (D-097), as pure verdicts over what the check read back.
 * Labels come from scripts/lib/check-detail.mjs only.
 */
export type LinkVerdict = true | 'link-not-normalised' | 'link-in-audit' | 'writes-allowed';

/**
 * A created item with a link: stored exactly `expected` (the normalised address), and its audit
 * entry says only `orderLink: 'added'`, with the address nowhere in it.
 */
export function createdLinkVerdict(
  stored: unknown,
  expected: string,
  audit: Record<string, unknown> | undefined,
): LinkVerdict {
  if (stored !== expected) return 'link-not-normalised';
  const host = new URL(expected).hostname;
  if (audit?.['orderLink'] !== 'added' || JSON.stringify(audit).includes(host)) {
    return 'link-in-audit';
  }
  return true;
}

/**
 * A refused call: `expectedCode`, and the item's stored link unchanged. Anything else: the call
 * went through (`writes-allowed`), or the response itself is the detail (`'response'`).
 */
export function refusedVerdict(
  res: { status: number; code: string | undefined },
  expectedCode: string,
  linkBefore: unknown,
  linkAfter: unknown,
): LinkVerdict | 'response' {
  if (res.status === 200 || linkAfter !== linkBefore) return 'writes-allowed';
  return res.code === expectedCode || 'response';
}
