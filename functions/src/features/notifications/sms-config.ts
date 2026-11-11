import { createHash, createHmac, randomInt } from 'node:crypto';

import type { SecretReader } from '../../core/runtime-secrets';
import { twilioCredentials, twilioSender, type SmsSender } from './sms-sender';

/**
 * Texts' configuration (D-180 §12). Twilio's credentials live in Secret Manager under these names
 * and are read at run time (core/runtime-secrets.ts), never bound at deploy: until the owner
 * creates them, texts are simply unavailable. Set them at the CLI prompt, never in chat or a file:
 *   gcloud secrets create TWILIO_ACCOUNT_SID --project pilotbin-dev --data-file=-
 *   gcloud secrets create TWILIO_AUTH_TOKEN --project pilotbin-dev --data-file=-
 */
export const TWILIO_ACCOUNT_SID = 'TWILIO_ACCOUNT_SID';
export const TWILIO_AUTH_TOKEN = 'TWILIO_AUTH_TOKEN';

/** Twilio's credentials, or null when either is missing or malformed. */
export async function readTwilioCredentials(reader: SecretReader) {
  const [sid, token] = await Promise.all([
    reader.read(TWILIO_ACCOUNT_SID),
    reader.read(TWILIO_AUTH_TOKEN),
  ]);
  return twilioCredentials(sid, token);
}

/** A sender from the credentials, or null (texts unavailable). */
export async function smsSenderFrom(
  reader: SecretReader,
  fetchImpl: typeof fetch = fetch,
): Promise<SmsSender | null> {
  const credentials = await readTwilioCredentials(reader);
  return credentials === null ? null : twilioSender(credentials, fetchImpl);
}

/** A 6-digit code, uniformly random. */
export function newSmsCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** The stored form of a code: bound to the person, so one person's hash says nothing of another's. */
export function smsCodeHash(uid: string, code: string): string {
  return createHash('sha256').update(`pilotbin-sms-code:${uid}:${code}`).digest('hex');
}

/**
 * The per-number counter's subject: a keyed hash, so the rate-limit documents never hold a phone
 * number (D-062's IP pattern).
 */
export function phoneCounterKey(linkKey: string, phone: string): string {
  return createHmac('sha256', linkKey).update(`sms-rate:${phone}`).digest('hex');
}

export const verificationText = (code: string) =>
  `Your Pilotbin code is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this text.`;
