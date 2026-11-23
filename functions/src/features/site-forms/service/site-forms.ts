import { createHmac } from 'node:crypto';

import {
  type joinWaitlistInputSchema,
  type sendContactMessageInputSchema,
  SITE_CONTACT_RETENTION_MS,
  siteConsentText,
  siteContactMessageDocSchema,
  siteEmailKey,
  siteWaitlistDocSchema,
  type Clock,
  type SiteFormResult,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { AppError } from '../../../core/errors';
import { logInfo } from '../../../core/logger';
import { readPlatformConfigInTransaction } from '../../../core/platform-config';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import { waitlistDocId } from './waitlist-id';

/**
 * The marketing site's two forms (docs/design/marketing-site.md §4). After App Check and the
 * strict input (the callable wrapper): the honeypot, then the switch and the limits (per salted IP
 * hash, and for the whole project, both forms sharing them), then the write, in one transaction.
 * Every success is the same `{ ok: true }`, new or repeated, so nobody can probe the list.
 */

export interface SiteFormDeps {
  clock: Clock;
  /** SITE_IP_SALT, validated (core/secrets.ts); throws INTERNAL when missing. */
  salt: () => string;
}

export interface SiteFormMeta {
  requestId: string;
  /** From the wrapper (`rawRequest.ip`); hashed here and never stored or logged. */
  clientIp?: string;
}

type WaitlistInput = z.output<typeof joinWaitlistInputSchema>;
type ContactInput = z.output<typeof sendContactMessageInputSchema>;

export const OK: SiteFormResult = { ok: true };

/** HMAC-SHA256 of the address under the secret salt: the only form of it a counter keeps. */
export function hashClientIp(ip: string, salt: string): string {
  return createHmac('sha256', salt).update(ip).digest('hex');
}

/** True when it was a bot: answered as a success, with nothing written or counted. */
export function caughtByHoneypot(operation: string, honeypot: string, meta: SiteFormMeta): boolean {
  if (honeypot === '') return false;
  logInfo('site form honeypot', {
    requestId: meta.requestId,
    operation,
    uid: null,
    outcome: 'honeypot',
  });
  return true;
}

/**
 * Runs `write` after the switch and both limits, in one transaction (reads before writes: the
 * config, both counters, then whatever `read` needs). A refusal writes nothing.
 */
export async function submit<Read>(
  meta: SiteFormMeta,
  deps: SiteFormDeps,
  read: (tx: Transaction) => Promise<Read>,
  write: (tx: Transaction, read: Read, now: Timestamp) => void,
): Promise<SiteFormResult> {
  if (meta.clientIp === undefined) throw new AppError('INTERNAL', 'client_ip_missing');
  const ipHash = hashClientIp(meta.clientIp, deps.salt());
  const nowMs = deps.clock.now().getTime();
  await db().runTransaction(async (tx) => {
    const config = await readPlatformConfigInTransaction(tx);
    if (config.featureFlags?.['siteForms'] !== true) {
      throw new AppError('SITE_FORMS_OFF', 'site_forms_off');
    }
    const { siteFormsPerHourPerIp: perIp, siteFormsPerDayGlobal: perDay } = config.rateLimits;
    if (perIp === undefined || perDay === undefined) {
      throw new AppError('INTERNAL', 'rate_limit_unset');
    }
    const ipCounter = await readCounter(tx, 'siteFormsPerHourPerIp', ipHash, nowMs);
    const globalCounter = await readCounter(tx, 'siteFormsPerDayGlobal', 'all', nowMs);
    const existing = await read(tx);
    consumeCounter(tx, ipCounter, perIp);
    consumeCounter(tx, globalCounter, perDay);
    write(tx, existing, Timestamp.fromMillis(nowMs));
  });
  return OK;
}

export async function joinWaitlist(
  input: WaitlistInput,
  meta: SiteFormMeta,
  deps: SiteFormDeps,
): Promise<SiteFormResult> {
  if (caughtByHoneypot('joinWaitlist', input.companyWebsite, meta)) return OK;
  const ref = db().doc(`siteWaitlist/${waitlistDocId(input.email)}`);
  return submit(
    meta,
    deps,
    async (tx) => {
      const snapshot = await tx.get(ref);
      if (!snapshot.exists) return undefined;
      const parsed = siteWaitlistDocSchema.safeParse(snapshot.data());
      if (!parsed.success) throw new AppError('INTERNAL', 'waitlist_entry_unreadable');
      return parsed.data;
    },
    (tx, existing, now) => {
      const shopAnswer = input.shopAnswer ?? existing?.shopAnswer;
      tx.set(
        ref,
        siteWaitlistDocSchema.parse({
          email: existing?.email ?? siteEmailKey(input.email),
          ...(shopAnswer === undefined || shopAnswer === '' ? {} : { shopAnswer }),
          // The server's text for the version the page sent, never text from the browser.
          consentVersion: input.consentVersion,
          consentText: siteConsentText(input.consentVersion),
          page: input.page,
          createdAt: existing?.createdAt ?? now,
          lastSubmittedAt: now,
          submissions: (existing?.submissions ?? 0) + 1,
        }),
      );
    },
  );
}

export async function sendContactMessage(
  input: ContactInput,
  meta: SiteFormMeta,
  deps: SiteFormDeps,
): Promise<SiteFormResult> {
  if (caughtByHoneypot('sendContactMessage', input.companyWebsite, meta)) return OK;
  const ref = db().collection('siteContactMessages').doc();
  return submit(
    meta,
    deps,
    () => Promise.resolve(undefined),
    (tx, _existing, now) => {
      tx.create(
        ref,
        siteContactMessageDocSchema.parse({
          name: input.name,
          // Lower-cased like the waitlist's, so the operator script finds a person's messages.
          email: siteEmailKey(input.email),
          ...(input.business === undefined || input.business === ''
            ? {}
            : { business: input.business }),
          topic: input.topic,
          message: input.message,
          consentVersion: input.consentVersion,
          consentText: siteConsentText(input.consentVersion),
          page: input.page,
          status: 'new',
          createdAt: now,
          // Removed by the TTL policy on deleteAt (firestore.indexes.json, D-164), 12 months on.
          deleteAt: Timestamp.fromMillis(now.toMillis() + SITE_CONTACT_RETENTION_MS),
        }),
      );
    },
  );
}
