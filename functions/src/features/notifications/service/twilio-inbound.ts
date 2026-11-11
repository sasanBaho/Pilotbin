import { smsConfigSchema, type Clock } from '@pilotbin/shared';

import { platformConfigRef } from '../../../core/platform-config';
import { verifyTwilioSignature } from '../twilio-signature';
import { recordOptOut } from './sms-settings';

/**
 * Texts sent to our toll-free number (D-180 §12, slice S3). On toll-free numbers the carriers and
 * Twilio enforce STOP themselves (and reply to it); this records it, so we stop trying and
 * Settings says so: STOP and its synonyms as `opted_out`, START as a fresh opt-in, and HELP
 * answered with how to manage texts. Anything else is ignored: we don't read replies. **Public by
 * design:** Twilio sends no Firebase token or App Check, so its signature is the only protection.
 * Nothing about the number or the message is logged.
 */
export const STOP_WORDS = new Set([
  'STOP',
  'STOPALL',
  'UNSUBSCRIBE',
  'CANCEL',
  'END',
  'QUIT',
  'OPTOUT',
  'REVOKE',
]);
export const START_WORDS = new Set(['START', 'UNSTOP', 'YES']);
export const HELP_WORDS = new Set(['HELP', 'INFO']);

export const HELP_TEXT =
  'Pilotbin low-stock alerts. Manage them at app.pilotbin.com. Reply STOP to stop. support@pilotbin.com';

export const MAX_BODY_BYTES = 64 * 1024;

export interface TwilioInboundRequest {
  method: string;
  rawBody: Buffer | undefined;
  signature: string | null;
}

export interface TwilioInboundDeps {
  /** TWILIO_AUTH_TOKEN, read at run time; null when it doesn't exist. */
  authToken: () => Promise<string | null>;
  clock: Clock;
}

export interface InboundResponse {
  status: number;
  contentType: 'text/xml' | 'text/plain';
  body: string;
  /** For the log line: what happened, never who. */
  outcome:
    'opted_out' | 'opted_in' | 'help' | 'ignored' | 'bad_signature' | 'not_configured' | 'refused';
}

const twiml = (message?: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${
    message === undefined ? '' : `<Message>${escapeXml(message)}</Message>`
  }</Response>`;

function escapeXml(text: string): string {
  return text.replace(
    /[<>&'"]/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c] ?? c,
  );
}

const PHONE = /^\+1[0-9]{10}$/;

/** The keyword a text means: Twilio's OptOutType when it sent one, else the text's first word. */
export function inboundKeyword(params: URLSearchParams): string {
  const type = params.get('OptOutType');
  if (type !== null && type.length > 0) return type.trim().toUpperCase();
  return (params.get('Body') ?? '').trim().split(/\s+/)[0]?.toUpperCase() ?? '';
}

export async function handleTwilioInbound(
  req: TwilioInboundRequest,
  deps: TwilioInboundDeps,
): Promise<InboundResponse> {
  const refused = (status: number, outcome: InboundResponse['outcome'], body: string) =>
    ({ status, contentType: 'text/plain', body, outcome }) as const;
  if (req.method !== 'POST') return refused(405, 'refused', 'method not allowed');
  const raw = req.rawBody;
  if (raw === undefined || raw.length > MAX_BODY_BYTES) return refused(413, 'refused', 'too large');

  // The URL Twilio signs is the one set in its console: platformConfig.sms.inboundUrl.
  const snap = await platformConfigRef().get();
  const sms = smsConfigSchema.safeParse((snap.data() ?? {})['sms']);
  const url = sms.success ? sms.data.inboundUrl : undefined;
  const token = url === undefined ? null : await deps.authToken();
  if (url === undefined || token === null) return refused(503, 'not_configured', 'not configured');

  const params = new URLSearchParams(raw.toString('utf8'));
  if (!verifyTwilioSignature(token, url, [...params.entries()], req.signature)) {
    return refused(403, 'bad_signature', 'bad signature');
  }

  const from = params.get('From') ?? '';
  const keyword = inboundKeyword(params);
  const nowMs = deps.clock.now().getTime();
  const ok = (outcome: InboundResponse['outcome'], message?: string): InboundResponse => ({
    status: 200,
    contentType: 'text/xml',
    body: twiml(message),
    outcome,
  });
  // With Twilio's Advanced Opt-Out (OptOutType sent), Twilio has already answered HELP with the
  // text set there (CLOUD_DEV_RUNBOOK §72): answering again would send two texts.
  if (HELP_WORDS.has(keyword)) {
    return params.get('OptOutType') === null ? ok('help', HELP_TEXT) : ok('help');
  }
  if (!PHONE.test(from)) return ok('ignored');
  if (STOP_WORDS.has(keyword)) {
    await recordOptOut(from, keyword.toLowerCase(), nowMs, 'opted_out');
    return ok('opted_out');
  }
  if (START_WORDS.has(keyword)) {
    await recordOptOut(from, keyword.toLowerCase(), nowMs, 'opted_in');
    return ok('opted_in');
  }
  return ok('ignored');
}
