import {
  ALL_EMPLOYEE_SWITCH_KEYS,
  companyDocSchema,
  currencyOf,
  employeeSwitches,
  systemClock,
  type Clock,
  type CompanyDoc,
  type UpdateCompanyResult,
  type updateCompanySettingsInputSchema,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readCompany, updateCompanyDoc } from '../repo/company-profile-repo';

type Input = z.output<typeof updateCompanySettingsInputSchema>;
type Changes = Input['changes'];
type Field = keyof Changes;

export interface UpdateCompanySettingsDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: UpdateCompanySettingsDeps = { clock: systemClock, writeAudit };

const FIELDS: readonly Field[] = ['allowNegativeStock', 'followUp', 'employees', 'currency'];

/**
 * The six switches to store (D-136 A3): what was sent, and for "See item costs", when a web app
 * older than A3 didn't send it, what is in force now, so such a save never turns it off.
 */
function employeesToStore(
  current: CompanyDoc['settings'],
  sent: NonNullable<Changes['employees']>,
) {
  return { ...sent, seeItemCosts: sent.seeItemCosts ?? employeeSwitches(current).seeItemCosts };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The requested settings whose value differs from what is stored. */
function changedFields(current: CompanyDoc['settings'], changes: Changes): Field[] {
  return FIELDS.filter((field) => {
    const next = changes[field];
    if (next === undefined) return false;
    if (field === 'followUp' && changes.followUp !== undefined) {
      const { minDaysBeforeFirst, minDaysBetween, maxPerRequest } = current.followUp;
      return !same(
        [minDaysBeforeFirst, minDaysBetween, maxPerRequest],
        [
          changes.followUp.minDaysBeforeFirst,
          changes.followUp.minDaysBetween,
          changes.followUp.maxPerRequest,
        ],
      );
    }
    if (field === 'employees' && changes.employees !== undefined) {
      // Against what is in force (stored over the defaults), so saving the defaults over
      // nothing stored is no change and writes nothing.
      const now = employeeSwitches(current);
      const next = employeesToStore(current, changes.employees);
      return ALL_EMPLOYEE_SWITCH_KEYS.some((key) => now[key] !== next[key]);
    }
    // Missing is USD (D-136), so choosing USD over nothing stored is no change.
    if (field === 'currency') return currencyOf(current) !== changes.currency;
    return !same(current[field], next);
  });
}

const followUpText = (f: CompanyDoc['settings']['followUp']) =>
  `${String(f.minDaysBeforeFirst)}d/${String(f.minDaysBetween)}d/${String(f.maxPerRequest)}`;

/**
 * Edits company settings (D-067, amended by D-070): "allow negative stock", follow-up timing in
 * whole days, what employees can do (D-135: the switches, all six stored on every save that
 * changes one; D-136 adds "See item costs") and the currency (D-136: a relabel, never a
 * conversion). Units are no longer edited here (D-070).
 * Manager only (`manage_settings`), class `write`. Same versioning as updateCompany (D-058):
 * `expectedVersion` must match unless every requested value is already stored.
 *
 * The audit entry names the changed fields, with their old and new values (follow-up timing as
 * "1d/1d/5"; each changed employee switch as `employees_<key>: 'on' | 'off'`; the currency as
 * `currencyFrom`/`currencyTo` codes, never an amount).
 */
export async function updateCompanySettings(
  context: CompanyContext,
  input: Input,
  requestId: string,
  deps: UpdateCompanySettingsDeps = defaultDeps,
): Promise<UpdateCompanyResult> {
  return db().runTransaction(async (tx) => {
    await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
    const snapshot = await readCompany(tx, context);
    const parsed = companyDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
    if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
    const current = parsed.data;

    const fields = changedFields(current.settings, input.changes);
    if (fields.length === 0) return { version: current.version, changed: false };
    if (current.version !== input.expectedVersion) throw new AppError('STALE_VERSION');

    const now = Timestamp.fromDate(deps.clock.now());
    const settings = { ...current.settings };
    const stored: Record<string, unknown> = { version: current.version + 1, updatedAt: now };
    for (const field of fields) {
      const value =
        field === 'employees' && input.changes.employees !== undefined
          ? employeesToStore(current.settings, input.changes.employees)
          : input.changes[field];
      (settings as Record<string, unknown>)[field] = value;
      stored[`settings.${field}`] = value;
    }
    // Write-side validation: the resulting document must still be a valid company.
    if (
      !companyDocSchema.safeParse({ ...current, settings, version: current.version + 1 }).success
    ) {
      throw new AppError('INVALID_INPUT');
    }
    updateCompanyDoc(tx, context, stored);

    const metadata: Record<string, string | number | boolean> = {
      changedFields: fields.join(','),
    };
    if (fields.includes('allowNegativeStock')) {
      metadata['allowNegativeStockFrom'] = current.settings.allowNegativeStock;
      metadata['allowNegativeStockTo'] = settings.allowNegativeStock;
    }
    if (fields.includes('followUp')) {
      metadata['followUpFrom'] = followUpText(current.settings.followUp);
      metadata['followUpTo'] = followUpText(settings.followUp);
    }
    if (fields.includes('employees') && settings.employees !== undefined) {
      // One flat key per switch that changed (D-135 §9); audit keys can't hold a dot.
      const before = employeeSwitches(current.settings);
      for (const key of ALL_EMPLOYEE_SWITCH_KEYS) {
        const after = settings.employees[key] === true;
        if (before[key] !== after) metadata[`employees_${key}`] = after ? 'on' : 'off';
      }
    }
    if (fields.includes('currency')) {
      metadata['currencyFrom'] = currencyOf(current.settings);
      metadata['currencyTo'] = currencyOf(settings);
    }
    deps.writeAudit(tx, context, {
      action: 'company.settings_updated',
      summary: 'Updated the company settings',
      targetType: 'company',
      targetId: context.companyId,
      metadata,
      requestId,
    });
    return { version: current.version + 1, changed: true };
  });
}
