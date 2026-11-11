/**
 * The only door to Twilio (D-180 §12): its Messages API over Node's own `fetch`, no SDK. Every test
 * uses a fake sender; nothing here runs unless texts are switched on and the credentials exist.
 * Nothing about the recipient or the message is logged here or by the caller.
 */
export interface OutgoingSms {
  to: string;
  from: string;
  body: string;
}

export type SmsSendResult =
  | { kind: 'sent'; messageId: string }
  /** Twilio didn't take it (429, 5xx before accepting): worth another try. */
  | { kind: 'retry' }
  /**
   * We don't know whether Twilio took it (a timeout, the network). Twilio's Messages API has no
   * idempotency key, so this is never retried: a lost alert beats a doubled text.
   */
  | { kind: 'unknown' }
  /** This text will never go: a number that can't get texts, a refused message. */
  | { kind: 'rejected' }
  /** The number replied STOP (Twilio error 21610): record it, never try again. */
  | { kind: 'opted_out' }
  /** Our credentials are wrong (401, 403, error 20003): stop the run and alert. */
  | { kind: 'unauthorized' };

export interface SmsSender {
  send(sms: OutgoingSms): Promise<SmsSendResult>;
}

export interface TwilioCredentials {
  accountSid: string;
  authToken: string;
}

const ACCOUNT_SID = /^AC[0-9a-f]{32}$/;
const AUTH_TOKEN = /^[0-9a-f]{32}$/;

/** Both credentials in Twilio's own formats, or null (texts unavailable). */
export function twilioCredentials(
  accountSid: string | null,
  authToken: string | null,
): TwilioCredentials | null {
  if (accountSid === null || authToken === null) return null;
  return ACCOUNT_SID.test(accountSid) && AUTH_TOKEN.test(authToken)
    ? { accountSid, authToken }
    : null;
}

/** Twilio's error codes that mean "never to this number". */
const OPTED_OUT = new Set([21610]);
const UNAUTHORIZED = new Set([20003]);

/** Maps Twilio's answer to what the caller does. */
export function classifyTwilioResponse(status: number, body: unknown): SmsSendResult {
  const fields = (body ?? {}) as { sid?: unknown; code?: unknown };
  if (status >= 200 && status < 300) {
    return typeof fields.sid === 'string' && /^(SM|MM)[0-9a-f]{32}$/.test(fields.sid)
      ? { kind: 'sent', messageId: fields.sid }
      : { kind: 'unknown' };
  }
  const code = typeof fields.code === 'number' ? fields.code : null;
  if (code !== null && OPTED_OUT.has(code)) return { kind: 'opted_out' };
  if (status === 401 || status === 403 || (code !== null && UNAUTHORIZED.has(code))) {
    return { kind: 'unauthorized' };
  }
  if (status === 429 || status >= 500) return { kind: 'retry' };
  return { kind: 'rejected' };
}

export const TWILIO_API = 'https://api.twilio.com/2010-04-01';
const TIMEOUT_MS = 15_000;

export function twilioSender(
  credentials: TwilioCredentials,
  fetchImpl: typeof fetch = fetch,
): SmsSender {
  const auth = Buffer.from(`${credentials.accountSid}:${credentials.authToken}`).toString('base64');
  return {
    async send(sms) {
      try {
        const response = await fetchImpl(
          `${TWILIO_API}/Accounts/${credentials.accountSid}/Messages.json`,
          {
            method: 'POST',
            headers: {
              authorization: `Basic ${auth}`,
              'content-type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({ To: sms.to, From: sms.from, Body: sms.body }).toString(),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          },
        );
        const body: unknown = await response.json().catch(() => null);
        return classifyTwilioResponse(response.status, body);
      } catch {
        return { kind: 'unknown' };
      }
    },
  };
}
