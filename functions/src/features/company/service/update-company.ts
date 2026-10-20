import {
  companyDocSchema,
  systemClock,
  type CompanyAddress,
  type CompanyDoc,
  type Clock,
  type updateCompanyInputSchema,
  type UpdateCompanyResult,
} from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { activeMemberMirrors, readCompany, updateCompanyDoc } from '../repo/company-profile-repo';

type Input = z.output<typeof updateCompanyInputSchema>;
type Changes = Input['changes'];
type Field = keyof Changes;

export interface UpdateCompanyDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: UpdateCompanyDeps = { clock: systemClock, writeAudit };

function sameAddress(a: CompanyAddress | undefined, b: CompanyAddress | null): boolean {
  if (a === undefined || b === null) return a === undefined && b === null;
  const keys: Array<keyof CompanyAddress> = [
    'line1',
    'line2',
    'city',
    'region',
    'postalCode',
    'country',
  ];
  return keys.every((key) => a[key] === b[key]);
}

/** The requested fields whose value differs from what is stored. */
function changedFields(current: CompanyDoc, changes: Changes): Field[] {
  const fields: Field[] = [];
  if (changes.name !== undefined && changes.name !== current.name) fields.push('name');
  if (changes.timezone !== undefined && changes.timezone !== current.timezone) {
    fields.push('timezone');
  }
  if (changes.phone !== undefined && (changes.phone ?? undefined) !== current.phone) {
    fields.push('phone');
  }
  if (changes.address !== undefined && !sameAddress(current.address, changes.address)) {
    fields.push('address');
  }
  return fields;
}

/**
 * Edits the company profile (D-058): name, time zone, phone, address — nothing else. Manager
 * only (`manage_settings`, checked by the wrapper and again here inside the transaction), a
 * `write` operation (allowed only in full access mode, D-059).
 *
 * - Optimistic concurrency: `expectedVersion` must match, unless every requested value is
 *   already stored (an applied retry), which returns `changed: false` without writing.
 * - A rename refreshes every active member's membership mirror in the same transaction.
 * - One audit entry per call: old and new values for name and time zone; only the names of the
 *   other changed fields (phone and address can be personal data; the audit log is permanent).
 */
export async function updateCompany(
  context: CompanyContext,
  input: Input,
  requestId: string,
  deps: UpdateCompanyDeps = defaultDeps,
): Promise<UpdateCompanyResult> {
  return db().runTransaction(async (tx) => {
    await reverifyInTransaction(tx, context);
    await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);
    const snapshot = await readCompany(tx, context);
    const parsed = companyDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
    if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
    const current = parsed.data;

    const fields = changedFields(current, input.changes);
    if (fields.length === 0) return { version: current.version, changed: false };
    if (current.version !== input.expectedVersion) throw new AppError('STALE_VERSION');

    // All reads before any write (Firestore transactions).
    const mirrors = fields.includes('name') ? await activeMemberMirrors(tx, context) : [];

    const now = Timestamp.fromDate(deps.clock.now());
    const next = { version: current.version + 1, updatedAt: now };
    const changed = new Set<string>(fields);
    const stored: Record<string, unknown> = {
      ...next,
      ...Object.fromEntries(
        fields.map((field) => [field, input.changes[field] ?? FieldValue.delete()]),
      ),
    };
    // Write-side validation: the resulting document must still be a valid company.
    const merged = Object.fromEntries(
      [
        ...Object.entries(current).filter(([key]) => !changed.has(key)),
        ...fields.map((field) => [field, input.changes[field]] as const),
        ...Object.entries(next),
      ].filter(([, value]) => value !== null),
    );
    if (!companyDocSchema.safeParse(merged).success) throw new AppError('INVALID_INPUT');

    updateCompanyDoc(tx, context, stored);
    const { name, timezone } = input.changes;
    if (name !== undefined && changed.has('name')) {
      for (const mirror of mirrors) tx.update(mirror, { companyName: name });
    }

    // Old and new values only for name and time zone; the rest by field name only.
    const metadata: Record<string, string> = { changedFields: fields.join(',') };
    if (name !== undefined && changed.has('name')) {
      metadata['nameFrom'] = current.name;
      metadata['nameTo'] = name;
    }
    if (timezone !== undefined && changed.has('timezone')) {
      metadata['timezoneFrom'] = current.timezone;
      metadata['timezoneTo'] = timezone;
    }
    deps.writeAudit(tx, context, {
      action: 'company.updated',
      summary: 'Updated the company details',
      targetType: 'company',
      targetId: context.companyId,
      metadata,
      requestId,
    });
    return { version: next.version, changed: true };
  });
}
