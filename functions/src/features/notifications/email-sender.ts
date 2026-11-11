/**
 * The only door to Resend (D-180 §5–§6): its HTTPS API over Node's own `fetch`, no SDK. Tests use
 * a fake sender. Nothing about the recipient is logged here or by the caller.
 */
export interface OutgoingEmail {
  from: string;
  replyTo: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
  /** Resend tags: our delivery and company IDs (never an address), echoed by its webhook. */
  tags: Array<{ name: string; value: string }>;
}

export type SendResult =
  | { kind: 'sent'; messageId: string }
  /** Worth another try later: 429, 5xx, a timeout, the network. */
  | { kind: 'retry' }
  /** This email will never go: a bad address or a refused message (4xx). */
  | { kind: 'rejected' }
  /** Our key or domain is wrong (401, 403): stop the run and alert, mark nothing failed. */
  | { kind: 'unauthorized' };

export interface EmailSender {
  /** `idempotencyKey`: Resend sends at most once per key for 24 h, so a retried timeout never doubles. */
  send(email: OutgoingEmail, idempotencyKey: string): Promise<SendResult>;
}

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails';
const TIMEOUT_MS = 15_000;

/** Maps Resend's answer to what the dispatcher does (D-180 §6). */
export function classifyResponse(status: number, body: unknown): SendResult {
  if (status >= 200 && status < 300) {
    const id = (body as { id?: unknown } | null)?.id;
    return typeof id === 'string' && id.length > 0 && id.length <= 200
      ? { kind: 'sent', messageId: id }
      : { kind: 'retry' };
  }
  if (status === 401 || status === 403) return { kind: 'unauthorized' };
  if (status === 429 || status >= 500) return { kind: 'retry' };
  return { kind: 'rejected' };
}

export function resendSender(apiKey: string, fetchImpl: typeof fetch = fetch): EmailSender {
  return {
    async send(email, idempotencyKey) {
      try {
        const response = await fetchImpl(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
          },
          body: JSON.stringify({
            from: email.from,
            to: [email.to],
            reply_to: email.replyTo,
            subject: email.subject,
            html: email.html,
            text: email.text,
            headers: email.headers,
            tags: email.tags,
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body: unknown = await response.json().catch(() => null);
        return classifyResponse(response.status, body);
      } catch {
        return { kind: 'retry' };
      }
    },
  };
}
