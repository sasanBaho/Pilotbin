import {
  companyDocSchema,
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
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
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

const FIELDS: readonly Field[] = ['allowNegativeStock', 'followUp'];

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
    return !same(current[field], next);
  });
}

const followUpText = (f: CompanyDoc['settings']['followUp']) =>
  `${String(f.minDaysBeforeFirst)}d/${String(f.minDaysBetween)}d/${String(f.maxPerRequest)}`;

/**
 * Edits company settings (D-067, amended by D-070): "allow negative stock" and follow-up timing
 * in whole days. Units are no longer edited here (D-070).
 * Manager only (`manage_settings`), class `write`. Same versioning as updateCompany (D-058):
 * `expectedVersion` must match unless every requested value is already stored.
 *
 * The audit entry names the changed fields, with their old and new values (follow-up timing as
 * "1d/1d/5").
 */
export async function updateCompanySettings(
  context: CompanyContext,
  input: Input,
  requestId: string,
  deps: UpdateCompanySettingsDeps = defaultDeps,
): Promise<UpdateCompanyResult> {
  return db().runTransaction(async (tx) => {
    await reverifyInTransaction(tx, context);
    await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);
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
      const value = input.changes[field];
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
