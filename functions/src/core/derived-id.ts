import { createHash } from 'node:crypto';

import type { CompanyContext } from './company-context';

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * The ID of a document a request creates: 20 letters and digits from
 * SHA-256(company|uid|scope|requestId), so a retry of the same request finds the document it
 * created (D-073). The raw requestId is never the ID; `scope` keeps kinds apart.
 */
export function deriveRequestDocId(
  context: CompanyContext,
  scope: string,
  requestId: string,
): string {
  const digest = createHash('sha256')
    .update(`${context.companyId}|${context.uid}|${scope}|${requestId}`)
    .digest();
  return Array.from(digest.subarray(0, 20), (byte) => BASE62[byte % 62]).join('');
}
