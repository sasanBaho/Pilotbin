import { timingSafeEqual } from 'node:crypto';

import {
  companyDocSchema,
  isChosenForTexts,
  normalizeCanadianPhone,
  notificationSettingsDocSchema,
  planDocSchema,
  planHasSms,
  SMS_CODE_MAX_TRIES,
  SMS_CODE_TTL_MS,
  smsAvailable,
  smsConsentText,
  smsOptOutDocSchema,
  smsPhoneDocSchema,
  subscriptionDocSchema,
  type Clock,
  type GetSmsStatusResult,
  type PlatformConfigDoc,
  type SmsConsentVersion,
} from '@pilotbin/shared';
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readPlatformConfigInTransaction } from '../../../core/platform-config';
import { companyDoc } from '../../../core/repo';
import { consumeCounter, readCounter } from '../../../core/rate-limit';
import { newSmsCode, phoneCounterKey, smsCodeHash, verificationText } from '../sms-config';
import type { SmsSender } from '../sms-sender';
import {
  planRef,
  settingsRef,
  smsOptOutRef,
  smsPhoneRef,
  subscriptionRef,
} from '../repo/notification-refs';

/**
 * A person's own texts (D-180 §12, slice S1; D-202): add a number with a 6-digit code, consent in
 * the exact versioned words, turn texts on or off per company, remove the number. Everything is
 * refused while `featureFlags.smsAlerts` is off (SMS_UNAVAILABLE) and outside a plan with
 * `features.smsAlerts` (Ultra, Premium). A manager may always set up their own; an employee only
 * while the company has chosen them (SMS_NOT_CHOSEN, D-202). Seeing the status, turning texts off
 * and removing the number are never refused for that. Audited without the number.
 */
export interface SmsSettingsDeps {
  clock: Clock;
  /** Made only when a code is actually sent; null when Twilio's credentials don't exist. */
  sender: () => Promise<SmsSender | null>;
  /** NOTIFY_LINK_KEY: keys the per-number counter's hash. */
  linkKey: () => string;
}

export interface Gate {
  config: PlatformConfigDoc;
  available: boolean;
  onPlan: boolean;
}

/** The switch, the sending number and the company's plan, read in the caller's transaction. */
export async function readGate(tx: Transaction, context: CompanyContext): Promise<Gate> {
  const config = await readPlatformConfigInTransaction(tx);
  const sub = subscriptionDocSchema.safeParse(
    (await tx.get(subscriptionRef(context.companyId))).data(),
  );
  let onPlan = false;
  if (sub.success) {
    const plan = planDocSchema.safeParse((await tx.get(planRef(sub.data.planId))).data());
    onPlan = plan.success && planHasSms(plan.data);
  }
  return { config, available: smsAvailable(config), onPlan };
}

export function assertGate(gate: Gate): void {
  if (!gate.available) throw new AppError('SMS_UNAVAILABLE');
  if (!gate.onPlan) throw new AppError('SMS_NOT_ON_PLAN');
}

/**
 * D-202: an employee may add a number or turn texts on only while the company has chosen them
 * (the company document, read in the caller's transaction). Managers always may.
 */
async function assertMaySetUp(tx: Transaction, context: CompanyContext): Promise<void> {
  if (context.role === 'manager') return;
  const company = companyDocSchema.safeParse((await tx.get(companyDoc(context))).data());
  if (!company.success || !isChosenForTexts(company.data.settings.smsAlerts, context.uid)) {
    throw new AppError('SMS_NOT_CHOSEN');
  }
}

export const isOptedOut = (data: unknown) => {
  const parsed = smsOptOutDocSchema.safeParse(data);
  return parsed.success && parsed.data.status === 'opted_out';
};

/** What Settings shows: switched on? on the plan? the number, a pending one, STOP, the choice. */
export async function getSmsStatus(
  context: CompanyContext,
  deps: { clock: Clock },
): Promise<GetSmsStatusResult> {
  const nowMs = deps.clock.now().getTime();
  return db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const gate = await readGate(tx, context);
    const [phoneSnap, settingsSnap] = await tx.getAll(
      smsPhoneRef(context.uid),
      settingsRef(context.uid, context.companyId),
    );
    const doc = smsPhoneDocSchema.safeParse(phoneSnap?.data());
    const phone = doc.success && doc.data.consent !== undefined ? (doc.data.phone ?? null) : null;
    const pending =
      doc.success &&
      doc.data.pending !== undefined &&
      doc.data.pending.expiresAt.toMillis() > nowMs &&
      doc.data.pending.tries < SMS_CODE_MAX_TRIES
        ? doc.data.pending.phone
        : null;
    const optedOut =
      phone === null ? false : isOptedOut((await tx.get(smsOptOutRef(phone))).data());
    const settings = notificationSettingsDocSchema.safeParse(settingsSnap?.data());
    return {
      available: gate.available,
      onPlan: gate.onPlan,
      phone,
      pendingPhone: pending,
      optedOut,
      stockAlerts: settings.success ? (settings.data.sms?.stockAlerts ?? 'off') : 'off',
    };
  });
}

/**
 * Sends a code to the number (S1 step 1): checked, counted (3 an hour per person, 10 a day per
 * number), stored hashed for 10 minutes with 5 tries, then texted. The code is texted after the
 * transaction (no side effects inside one).
 */
export async function startSmsVerification(
  context: CompanyContext,
  input: { phone: string },
  deps: SmsSettingsDeps,
): Promise<{ phone: string; expiresAtMs: number }> {
  const phone = normalizeCanadianPhone(input.phone);
  if (phone === null) throw new AppError('INVALID_INPUT', 'phone_not_canadian');
  const nowMs = deps.clock.now().getTime();
  const expiresAtMs = nowMs + SMS_CODE_TTL_MS;
  const code = newSmsCode();
  const from = await db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const gate = await readGate(tx, context);
    const [optSnap, phoneSnap] = await tx.getAll(smsOptOutRef(phone), smsPhoneRef(context.uid));
    const perUser = await readCounter(tx, 'smsVerificationsPerHourPerUser', context.uid, nowMs);
    const perPhone = await readCounter(
      tx,
      'smsVerificationsPerDayPerPhone',
      phoneCounterKey(deps.linkKey(), phone),
      nowMs,
    );
    assertGate(gate);
    await assertMaySetUp(tx, context);
    if (isOptedOut(optSnap?.data())) throw new AppError('SMS_OPTED_OUT');
    const limits = gate.config.rateLimits;
    if (
      limits.smsVerificationsPerHourPerUser === undefined ||
      limits.smsVerificationsPerDayPerPhone === undefined
    ) {
      throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    }
    consumeCounter(tx, perUser, limits.smsVerificationsPerHourPerUser);
    consumeCounter(tx, perPhone, limits.smsVerificationsPerDayPerPhone);
    const existing = smsPhoneDocSchema.safeParse(phoneSnap?.data());
    const kept: Record<string, unknown> = existing.success ? { ...existing.data } : {};
    Reflect.deleteProperty(kept, 'pending');
    tx.set(smsPhoneRef(context.uid), {
      ...kept,
      pending: {
        phone,
        codeHash: smsCodeHash(context.uid, code),
        expiresAt: Timestamp.fromMillis(expiresAtMs),
        tries: 0,
      },
      updatedAt: Timestamp.fromMillis(nowMs),
    });
    // assertGate made sure `sms` is set.
    return gate.config.sms?.fromNumber ?? '';
  });

  const sender = await deps.sender();
  if (sender === null) throw new AppError('SMS_UNAVAILABLE', 'twilio_credentials_missing');
  const result = await sender.send({ to: phone, from, body: verificationText(code) });
  if (result.kind === 'sent') return { phone, expiresAtMs };
  if (result.kind === 'opted_out') {
    await recordOptOut(phone, 'provider', nowMs);
    throw new AppError('SMS_OPTED_OUT');
  }
  throw new AppError('SMS_SEND_FAILED', `twilio_${result.kind}`);
}

/** Records what a number said (STOP, START…, or Twilio's refusal of a send). */
export async function recordOptOut(
  phone: string,
  keyword: string,
  nowMs: number,
  status: 'opted_out' | 'opted_in' = 'opted_out',
): Promise<void> {
  await db().runTransaction((tx: Transaction) => {
    tx.set(smsOptOutRef(phone), { status, keyword, changedAt: Timestamp.fromMillis(nowMs) });
    return Promise.resolve();
  });
}

const sameHash = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

type ConfirmOutcome = { kind: 'invalid' } | { kind: 'opted_out' } | { kind: 'ok'; phone: string };

/**
 * Checks the code (S1 step 2) and records the consent the person agreed to: the version, the exact
 * words with their number, and the time. Turns texts on for this company. A wrong code uses up a
 * try (saved, then refused); the fifth wrong try ends the code.
 */
export async function confirmSmsVerification(
  context: CompanyContext,
  input: { code: string; consentVersion: SmsConsentVersion; requestId: string },
  deps: { clock: Clock },
): Promise<{ phone: string; stockAlerts: 'on' }> {
  const nowMs = deps.clock.now().getTime();
  const at = Timestamp.fromMillis(nowMs);
  const outcome = await db().runTransaction(async (tx: Transaction): Promise<ConfirmOutcome> => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const gate = await readGate(tx, context);
    const ref = smsPhoneRef(context.uid);
    const [phoneSnap, settingsSnap] = await tx.getAll(
      ref,
      settingsRef(context.uid, context.companyId),
    );
    assertGate(gate);
    await assertMaySetUp(tx, context);
    const doc = smsPhoneDocSchema.safeParse(phoneSnap?.data());
    const pending = doc.success ? doc.data.pending : undefined;
    if (pending === undefined) return { kind: 'invalid' };
    const optSnap = await tx.get(smsOptOutRef(pending.phone));
    if (pending.expiresAt.toMillis() <= nowMs || pending.tries >= SMS_CODE_MAX_TRIES) {
      tx.update(ref, { pending: FieldValue.delete(), updatedAt: at });
      return { kind: 'invalid' };
    }
    if (!sameHash(pending.codeHash, smsCodeHash(context.uid, input.code))) {
      const tries = pending.tries + 1;
      tx.update(
        ref,
        tries >= SMS_CODE_MAX_TRIES
          ? { pending: FieldValue.delete(), updatedAt: at }
          : { pending: { ...pending, tries }, updatedAt: at },
      );
      return { kind: 'invalid' };
    }
    if (isOptedOut(optSnap.data())) {
      tx.update(ref, { pending: FieldValue.delete(), updatedAt: at });
      return { kind: 'opted_out' };
    }
    tx.set(ref, {
      phone: pending.phone,
      verifiedAt: at,
      consent: {
        version: input.consentVersion,
        text: smsConsentText(input.consentVersion, pending.phone),
        at,
      },
      updatedAt: at,
    });
    const settings = notificationSettingsDocSchema.safeParse(settingsSnap?.data());
    tx.set(settingsRef(context.uid, context.companyId), {
      email: settings.success ? settings.data.email : { stockAlerts: 'immediate' },
      sms: { stockAlerts: 'on' },
      updatedAt: at,
      version: settings.success ? settings.data.version + 1 : 1,
    });
    writeAudit(tx, context, {
      action: 'notifications.sms_enabled',
      summary: 'Added a phone number and turned on low-stock texts for themselves',
      targetType: 'member',
      targetId: context.uid,
      metadata: { consentVersion: input.consentVersion },
      requestId: input.requestId,
    });
    return { kind: 'ok', phone: pending.phone };
  });
  if (outcome.kind === 'invalid') throw new AppError('SMS_CODE_INVALID');
  if (outcome.kind === 'opted_out') throw new AppError('SMS_OPTED_OUT');
  return { phone: outcome.phone, stockAlerts: 'on' };
}

/**
 * Removes the person's number and consent (works even with texts switched off, so nobody is
 * stuck with a number on file). This company's texts go off; any other company's stop at send.
 */
export async function removeSmsPhone(
  context: CompanyContext,
  input: { requestId: string },
  deps: { clock: Clock },
): Promise<{ removed: boolean }> {
  const at = Timestamp.fromMillis(deps.clock.now().getTime());
  return db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const ref = smsPhoneRef(context.uid);
    const [phoneSnap, settingsSnap] = await tx.getAll(
      ref,
      settingsRef(context.uid, context.companyId),
    );
    const settings = notificationSettingsDocSchema.safeParse(settingsSnap?.data());
    if (phoneSnap?.exists !== true) return { removed: false };
    tx.delete(ref);
    if (settings.success && settings.data.sms?.stockAlerts === 'on') {
      tx.set(settingsRef(context.uid, context.companyId), {
        ...settings.data,
        sms: { stockAlerts: 'off' },
        updatedAt: at,
        version: settings.data.version + 1,
      });
    }
    writeAudit(tx, context, {
      action: 'notifications.sms_removed',
      summary: 'Removed their phone number for low-stock texts',
      targetType: 'member',
      targetId: context.uid,
      metadata: {},
      requestId: input.requestId,
    });
    return { removed: true };
  });
}

/**
 * Whether texts may be turned on for this company now: switched on, on the plan, a manager or a
 * chosen employee (D-202), a verified number with consent that hasn't replied STOP. Throws the
 * reason. For updateNotificationSettings.
 */
export async function assertSmsCanTurnOn(tx: Transaction, context: CompanyContext): Promise<void> {
  const gate = await readGate(tx, context);
  const doc = smsPhoneDocSchema.safeParse((await tx.get(smsPhoneRef(context.uid))).data());
  const phone = doc.success && doc.data.consent !== undefined ? doc.data.phone : undefined;
  const optedOut =
    phone === undefined ? false : isOptedOut((await tx.get(smsOptOutRef(phone))).data());
  assertGate(gate);
  await assertMaySetUp(tx, context);
  if (phone === undefined) throw new AppError('SMS_NO_PHONE');
  if (optedOut) throw new AppError('SMS_OPTED_OUT');
}
