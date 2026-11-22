import {
  companyDocSchema,
  memberDocSchema,
  notificationSettingsDocSchema,
  smsPersonStatus,
  smsPhoneDocSchema,
  type Clock,
  type CompanySmsAlerts,
  type GetSmsAlertSettingsResult,
  type SmsAlertMode,
  type SmsTeamMember,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection, companyDoc } from '../../../core/repo';
import { settingsRef, smsOptOutRef, smsPhoneRef } from '../repo/notification-refs';
import { assertGate, isOptedOut, readGate } from './sms-settings';

/**
 * The company's low-stock texts (D-202): on or off, and who gets them ("All managers", or one or
 * two chosen members of any role). Managers only (`manage_settings`), class `account`, so turning
 * texts off or taking someone off the list works in every access mode; turning them on, or adding
 * someone, needs `write` access, the switch and the plan. The choice is uids on the company
 * document; nobody's number is ever read into an answer.
 */

/** Active members the card lists (more than any plan allows). */
const TEAM_MAX = 100;

/** What the card shows: the switch, the plan, the choice, and each active member's status. */
export async function getSmsAlertSettings(
  context: CompanyContext,
): Promise<GetSmsAlertSettingsResult> {
  return db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const gate = await readGate(tx, context);
    const company = companyDocSchema.safeParse((await tx.get(companyDoc(context))).data());
    const settings = company.success ? company.data.settings.smsAlerts : undefined;
    const membersSnap = await tx.get(
      companyCollection(context, 'members').where('status', '==', 'active').limit(TEAM_MAX),
    );
    const members = membersSnap.docs.flatMap((d) => {
      const m = memberDocSchema.safeParse(d.data());
      return m.success && m.data.status === 'active' ? [m.data] : [];
    });
    const personal =
      members.length === 0
        ? []
        : await tx.getAll(
            ...members.flatMap((m) => [settingsRef(m.uid, context.companyId), smsPhoneRef(m.uid)]),
          );
    const phones = members.map((_, i) => {
      const doc = smsPhoneDocSchema.safeParse(personal[i * 2 + 1]?.data());
      return doc.success && doc.data.consent !== undefined ? (doc.data.phone ?? null) : null;
    });
    const withPhone = phones.filter((p): p is string => p !== null);
    const optSnaps =
      withPhone.length === 0 ? [] : await tx.getAll(...withPhone.map((p) => smsOptOutRef(p)));
    const optedOut = new Set(withPhone.filter((_, i) => isOptedOut(optSnaps[i]?.data())));

    const team: SmsTeamMember[] = members.map((m, i) => {
      const own = notificationSettingsDocSchema.safeParse(personal[i * 2]?.data());
      const phone = phones[i] ?? null;
      return {
        uid: m.uid,
        name: m.displayName.slice(0, 80),
        role: m.role,
        status: smsPersonStatus({
          hasPhone: phone !== null,
          optedOut: phone !== null && optedOut.has(phone),
          choice: own.success ? (own.data.sms?.stockAlerts ?? null) : null,
        }),
      };
    });
    team.sort(
      (a, b) =>
        Number(b.role === 'manager') - Number(a.role === 'manager') ||
        a.name.localeCompare(b.name, 'en-CA') ||
        a.uid.localeCompare(b.uid),
    );
    return {
      available: gate.available,
      onPlan: gate.onPlan,
      enabled: settings?.enabled ?? false,
      mode: settings?.mode ?? 'managers',
      recipients: settings?.recipients ?? [],
      team,
    };
  });
}

const sameChoice = (
  a: Pick<CompanySmsAlerts, 'enabled' | 'mode' | 'recipients'>,
  b: Pick<CompanySmsAlerts, 'enabled' | 'mode' | 'recipients'>,
) =>
  a.enabled === b.enabled &&
  a.mode === b.mode &&
  a.recipients.length === b.recipients.length &&
  a.recipients.every((uid) => b.recipients.includes(uid));

/** "Sam Lee", "Sam Lee and Bob Ray". */
const names = (list: string[]) => list.join(' and ');

/**
 * Saves the whole choice. With texts on, every chosen uid must be an active member of this company
 * (MEMBER_NOT_FOUND otherwise, the same for each reason); turning them off is never refused for it. Turning texts on, changing the mode
 * while on, or adding someone is an expansion: it needs `write` access (not read-only), texts
 * switched on for the project and the plan. Turning them off or taking someone off never does.
 * The same choice again changes nothing. One audit entry, with the chosen names and no number.
 */
export async function updateSmsAlertSettings(
  context: CompanyContext,
  input: { enabled: boolean; mode: SmsAlertMode; recipients: string[]; requestId: string },
  deps: { clock: Clock },
): Promise<{ changed: boolean }> {
  const nowMs = deps.clock.now().getTime();
  return db().runTransaction(async (tx: Transaction) => {
    await reverifyAccessInTransaction(tx, context, 'account');
    const companyRef = companyDoc(context);
    const company = companyDocSchema.safeParse((await tx.get(companyRef)).data());
    if (!company.success) throw new AppError('INTERNAL', 'company_unreadable');
    const current = company.data.settings.smsAlerts ?? {
      enabled: false,
      mode: 'managers' as const,
      recipients: [],
    };
    const next = {
      enabled: input.enabled,
      mode: input.mode,
      recipients: input.mode === 'chosen' ? input.recipients : [],
    };
    if (company.data.settings.smsAlerts !== undefined && sameChoice(current, next)) {
      return { changed: false };
    }
    // Turning texts off never fails on who was chosen (one of them may have just been removed).
    const memberSnaps =
      next.recipients.length === 0 || !next.enabled
        ? []
        : await tx.getAll(
            ...next.recipients.map((uid) => companyCollection(context, 'members').doc(uid)),
          );
    const chosen = memberSnaps.map((snap) => {
      const m = memberDocSchema.safeParse(snap.data());
      if (!m.success || m.data.status !== 'active') throw new AppError('MEMBER_NOT_FOUND');
      return m.data;
    });
    const expands =
      next.enabled &&
      (!current.enabled ||
        current.mode !== next.mode ||
        next.recipients.some((uid) => !current.recipients.includes(uid)));
    if (expands) {
      await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
      assertGate(await readGate(tx, context));
    }

    const at = Timestamp.fromMillis(nowMs);
    const smsAlerts: CompanySmsAlerts = { ...next, updatedAt: at, updatedBy: context.uid };
    const settings = { ...company.data.settings, smsAlerts };
    if (
      !companyDocSchema.safeParse({
        ...company.data,
        settings,
        updatedAt: at,
        version: company.data.version + 1,
      }).success
    ) {
      throw new AppError('INVALID_INPUT');
    }
    tx.update(companyRef, {
      'settings.smsAlerts': smsAlerts,
      updatedAt: at,
      version: company.data.version + 1,
    });
    const chosenNames = chosen.map((m) => m.displayName.slice(0, 80));
    writeAudit(tx, context, {
      action: 'notifications.sms_company_updated',
      summary: !next.enabled
        ? 'Turned off low-stock texts for the company'
        : next.mode === 'managers'
          ? 'Low-stock texts go to all managers'
          : `Low-stock texts go to ${names(chosenNames)}`.slice(0, 300),
      targetType: 'company',
      targetId: context.companyId,
      metadata: {
        enabled: next.enabled,
        mode: next.mode,
        recipients: next.recipients.length,
        enabledBefore: current.enabled,
      },
      requestId: input.requestId,
    });
    return { changed: true };
  });
}
