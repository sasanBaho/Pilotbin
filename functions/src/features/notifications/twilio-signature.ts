import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Twilio's request signature (D-180 §12): base64 of HMAC-SHA1 with the account's auth token over
 * the exact URL Twilio called followed by every POST field, sorted by name, as name then value.
 * Our own code, no SDK; tested against the example in Twilio's security docs.
 */
export function twilioSignature(
  authToken: string,
  url: string,
  params: ReadonlyArray<readonly [string, string]>,
): string {
  const data = [...params]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .reduce((acc, [name, value]) => acc + name + value, url);
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

export function verifyTwilioSignature(
  authToken: string,
  url: string,
  params: ReadonlyArray<readonly [string, string]>,
  header: string | null,
): boolean {
  if (header === null || header.length === 0 || header.length > 100) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(header);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
