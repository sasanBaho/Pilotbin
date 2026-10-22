import { randomUUID } from 'node:crypto';

import {
  companyDocSchema,
  isCompanyId,
  legacyCompanyFields,
  migrationOperatorEntrySchema,
  type Clock,
  type CompanyId,
  type LegacyCompanyField,
} from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';

import { db } from '../core/admin';
import { writeJobAudit } from '../core/audit';
import { jobCompanyDoc, jobCompanyList } from '../core/repo';
import type { OperatorIo } from './cli';
import { checkTarget, Refusal } from './guards';

/**
 * `pnpm operator migrate-company-settings --project pilotbin-dev [--apply]` (D-070).
 *
 * Moves every company still in the old shape to the new one: follow-up timing from hours to whole
 * days (rounded up, 1–30, by the shared tolerant read), and phone and address deleted. A dry run
 * by default. With --apply, an interactive terminal and the number of companies typed back. One
 * transaction per company, which re-reads it and changes it only if it still has old fields, so
 * running it again changes nothing. Each change is audited: operatorAuditLog and a company entry,
 * field names only. It prints the target, counts and field names, nothing else: no company IDs or
 * names, no phone numbers or addresses, not the operator's identity.
 *
 * Remove this command once pilotbin-dev is migrated (D-070, pre-launch checklist).
 */
export const MIGRATE_COMMAND = 'migrate-company-settings';

export const MIGRATION_REASON =
  'D-070 settings migration: follow-up timing in days; phone and address removed';

const PHRASES: Record<LegacyCompanyField, string> = {
  followUp: 'moved follow-up timing to days',
  phone: 'removed the phone number',
  address: 'removed the address',
};

/** "Pilotbin moved follow-up timing to days and removed the phone number". */
export function migrationSummary(fields: readonly LegacyCompanyField[]): string {
  const parts = fields.map((f) => PHRASES[f]);
  const text =
    parts.length <= 1
      ? parts.join('')
      : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
  return `Pilotbin ${text}`;
}

export interface Scan {
  /** Companies with at least one old field, by ID (never printed). */
  pending: CompanyId[];
  byField: Record<LegacyCompanyField, number>;
  /** Documents with old fields that would still be invalid, or IDs that aren't company IDs. */
  malformed: number;
}

/** Reads every company once and counts what the migration would change. Writes nothing. */
export async function scanCompanies(): Promise<Scan> {
  const scan: Scan = { pending: [], byField: { followUp: 0, phone: 0, address: 0 }, malformed: 0 };
  for (const snapshot of (await jobCompanyList().get()).docs) {
    const raw: unknown = snapshot.data();
    const fields = legacyCompanyFields(raw);
    if (fields.length === 0) continue;
    if (!isCompanyId(snapshot.id) || !companyDocSchema.safeParse(raw).success) {
      scan.malformed += 1;
      continue;
    }
    scan.pending.push(snapshot.id);
    for (const field of fields) scan.byField[field] += 1;
  }
  return scan;
}

export type CompanyOutcome =
  { kind: 'migrated'; fields: LegacyCompanyField[] } | { kind: 'already' } | { kind: 'malformed' };

/** One company, in one transaction: only if it still has old fields when it is re-read. */
export async function migrateCompany(
  companyId: CompanyId,
  input: { operatorEmail: string; clock: Clock },
): Promise<CompanyOutcome> {
  return db().runTransaction(async (tx) => {
    const ref = jobCompanyDoc(companyId);
    const raw: unknown = (await tx.get(ref)).data();
    const fields = legacyCompanyFields(raw);
    if (fields.length === 0) return { kind: 'already' };
    const parsed = companyDocSchema.safeParse(raw);
    if (!parsed.success) return { kind: 'malformed' };

    const stamp = Timestamp.fromDate(input.clock.now());
    const changes: Record<string, unknown> = {
      version: parsed.data.version + 1,
      updatedAt: stamp,
    };
    if (fields.includes('followUp')) changes['settings.followUp'] = parsed.data.settings.followUp;
    if (fields.includes('phone')) changes['phone'] = FieldValue.delete();
    if (fields.includes('address')) changes['address'] = FieldValue.delete();
    tx.update(ref, changes);

    const requestId = randomUUID();
    const changedFields = fields.join(',');
    const companyAudit = writeJobAudit(tx, companyId, 'operator', {
      action: 'operator.settings_migrated',
      summary: migrationSummary(fields),
      targetType: 'company',
      targetId: companyId,
      metadata: { changedFields },
      requestId,
    });
    const operatorRef = db().collection('operatorAuditLog').doc();
    const entry = migrationOperatorEntrySchema.omit({ createdAt: true }).parse({
      action: 'operator.settings_migrated',
      companyId,
      operatorEmail: input.operatorEmail,
      reason: MIGRATION_REASON,
      changedFields,
      requestId,
      companyAuditId: companyAudit.id,
    });
    tx.create(operatorRef, { ...entry, createdAt: FieldValue.serverTimestamp() });
    return { kind: 'migrated', fields };
  });
}

const EMULATOR_OPERATOR = 'emulator-operator@example.com';

const USAGE = 'Usage: pnpm operator migrate-company-settings --project <id> [--apply]';

/** The command line for the migration; the same guards as the other operator commands. */
export async function runMigration(args: readonly string[], io: OperatorIo): Promise<number> {
  let project: string | undefined;
  let apply = false;
  const rest = [...args];
  while (rest.length > 0) {
    const flag = rest.shift();
    if (flag === '--apply' && !apply) apply = true;
    else if (flag === '--project' && project === undefined && rest.length > 0)
      project = rest.shift();
    else throw new Refusal(USAGE);
  }
  const target = checkTarget(project, io.env);
  if (apply && !io.isTty) {
    throw new Refusal('Refusing: --apply needs an interactive terminal to confirm.');
  }
  io.print(
    `${MIGRATE_COMMAND} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}${
      apply ? '' : ' [dry run: add --apply to change it]'
    }`,
  );
  io.connect(target);
  // Recorded in operatorAuditLog; not printed.
  const operator = target.mode === 'emulator' ? EMULATOR_OPERATOR : await io.identity(target);

  const scan = await scanCompanies();
  const n = scan.pending.length;
  io.print(`Companies to migrate: ${String(n)}`);
  io.print(
    `  followUp: ${String(scan.byField.followUp)}, phone: ${String(scan.byField.phone)}, address: ${String(scan.byField.address)}`,
  );
  if (scan.malformed > 0) {
    io.print(`Left alone (not valid even after conversion): ${String(scan.malformed)}`);
  }
  if (n === 0) {
    io.print('Nothing to migrate.');
    return 0;
  }
  if (!apply) {
    io.print('Dry run: nothing was changed.');
    return 0;
  }
  const typed = (await io.prompt(`Type ${String(n)} to migrate ${String(n)} companies: `)).trim();
  if (typed !== String(n)) {
    io.print('Not confirmed. Nothing was changed.');
    return 1;
  }
  const done = { migrated: 0, already: 0, malformed: 0, failed: 0 };
  for (const companyId of scan.pending) {
    try {
      done[(await migrateCompany(companyId, { operatorEmail: operator, clock: io.clock })).kind] +=
        1;
    } catch {
      done.failed += 1;
    }
  }
  io.print(
    `Done: migrated ${String(done.migrated)}, already migrated ${String(done.already)}, left alone ${String(done.malformed)}, failed ${String(done.failed)}.`,
  );
  return done.failed > 0 ? 1 : 0;
}
