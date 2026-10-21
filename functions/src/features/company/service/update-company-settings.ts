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

const FIELDS: readonly Field[] = ['units', 'allowNegativeStock', 'followUp'];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The requested settings whose value differs from what is stored. */
function changedFields(current: CompanyDoc['settings'], changes: Changes): Field[] {
  return FIELDS.filter((field) => {
    const next = changes[field];
    if (next === undefined) return false;
    if (field === 'followUp' && changes.followUp !== undefined) {
      const { minHoursBeforeFirst, minHoursBetween, maxPerRequest } = current.followUp;
      return !same(
        [minHoursBeforeFirst, minHoursBetween, maxPerRequest],
        [
          changes.followUp.minHoursBeforeFirst,
          changes.followUp.minHoursBetween,
          changes.followUp.maxPerRequest,
        ],
      );
    }
    return !same(current[field], next);
  });
}

const followUpText = (f: CompanyDoc['settings']['followUp']) =>
  `${String(f.minHoursBeforeFirst)}h/${String(f.minHoursBetween)}h/${String(f.maxPerRequest)}`;

/**
 * Edits company settings (D-067): the unit list, "allow negative stock", and follow-up timing.
 * Manager only (`manage_settings`), class `write`. Same versioning as updateCompany (D-058):
 * `expectedVersion` must match unless every requested value is already stored. Units reuse the
 * shared unit schema (1–100, trimmed, no control characters, export-safe). Changing units never
 * rewrites items; they keep their own unit and precision (D-049).
 *
 * The audit entry names the changed fields, with old and new values for the small ones and only
 * the unit counts for the unit list.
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
    if (fields.includes('units')) {
      metadata['unitCountFrom'] = current.settings.units.length;
      metadata['unitCountTo'] = settings.units.length;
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
