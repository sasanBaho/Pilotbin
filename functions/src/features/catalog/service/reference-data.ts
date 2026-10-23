import {
  categoryDocSchema,
  hasCapability,
  locationDocSchema,
  MAX_REFERENCE_ENTRIES,
  nameKey,
  REFERENCE_FIELDS,
  supplierDocSchema,
  systemClock,
  type Clock,
  type CreateReferenceEntryResult,
  type createReferenceEntryInputSchema,
  type ReferenceField,
  type ReferenceKind,
  type ReferenceStatusResult,
  type referenceEntryTargetSchema,
  type UpdateReferenceEntryResult,
  type updateReferenceEntryInputSchema,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { runContendedTransaction } from '../../../core/transactions';
import { writeAudit } from '../../../core/audit';
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { reserveUnique } from '../../../core/uniqueness';
import { countReferenceEntries, referenceEntryRef } from '../repo/reference-repo';

type CreateInput = z.output<typeof createReferenceEntryInputSchema>;
type UpdateInput = z.output<typeof updateReferenceEntryInputSchema>;
type Target = z.output<typeof referenceEntryTargetSchema>;

export interface ReferenceDataDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: ReferenceDataDeps = { clock: systemClock, writeAudit };

const DOC_SCHEMAS = {
  category: categoryDocSchema,
  supplier: supplierDocSchema,
  location: locationDocSchema,
} as const;

/** A stored entry, any kind: the name, status and version every kind has, plus its own fields. */
type StoredEntry = Record<string, unknown> & {
  name: string;
  status: 'active' | 'archived';
  version: number;
};

const NOUN: Record<ReferenceKind, string> = {
  category: 'category',
  supplier: 'supplier',
  location: 'location',
};

/** The new entry's ID, derived from the request so a retry finds it (D-073). */
export function deriveEntryId(context: CompanyContext, kind: ReferenceKind, requestId: string) {
  return deriveRequestDocId(context, kind, requestId);
}

/** Parses a stored entry; anything malformed is a server fault, never shown to the caller. */
function parseEntry(kind: ReferenceKind, data: unknown): StoredEntry {
  const parsed = DOC_SCHEMAS[kind].safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'reference_entry_unreadable');
  return parsed.data;
}

/** The document to store; it must pass the kind's strict schema (write-side validation). */
function toStored(kind: ReferenceKind, doc: Record<string, unknown>): StoredEntry {
  const parsed = DOC_SCHEMAS[kind].safeParse(doc);
  if (!parsed.success) throw new AppError('INVALID_INPUT');
  return parsed.data;
}

/** The checks every reference-data write repeats inside its transaction (D-058, D-059). */
async function reverify(tx: Transaction, context: CompanyContext, deps: ReferenceDataDeps) {
  await reverifyInTransaction(tx, context);
  await reverifyEntitlementInTransaction(tx, context, 'write', deps.clock);
}

/**
 * Audit metadata names an entry by its name only. Supplier contact details and notes never go
 * into it, only the names of the fields that were set or changed (D-072): metadata is built
 * from this function's own keys, never from the input.
 */
function auditMetadata(
  name: string,
  extra: { fields?: readonly string[]; nameFrom?: string } = {},
): Record<string, string> {
  const metadata: Record<string, string> = { name };
  if (extra.fields !== undefined && extra.fields.length > 0) {
    metadata['changedFields'] = extra.fields.join(',');
  }
  if (extra.nameFrom !== undefined) metadata['nameFrom'] = extra.nameFrom;
  return metadata;
}

/**
 * createReferenceEntry (FR-REF-01..03, D-072, D-073, D-077). Categories: any member
 * (`create_categories`); suppliers and locations: managers (`manage_catalog`). Class `write`. The name is reserved through the uniqueness guards in the same transaction; at most
 * MAX_REFERENCE_ENTRIES of one kind. Idempotent per requestId.
 */
export async function createReferenceEntry(
  context: CompanyContext,
  input: CreateInput,
  requestId: string,
  deps: ReferenceDataDeps = defaultDeps,
): Promise<CreateReferenceEntryResult> {
  const { kind, ...fields } = input.entry;
  const id = deriveEntryId(context, kind, input.requestId);
  // Any member may add a category; suppliers and locations stay with managers (D-077).
  if (kind !== 'category' && !hasCapability(context.role, 'manage_catalog')) {
    throw new AppError('PERMISSION_DENIED', 'kind_needs_manage_catalog');
  }
  return runContendedTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const ref = referenceEntryRef(context, kind, id);
    if ((await tx.get(ref)).exists) return { id, created: false };
    if ((await countReferenceEntries(tx, context, kind)) >= MAX_REFERENCE_ENTRIES) {
      throw new AppError('ENTRY_LIMIT_REACHED');
    }
    const commit = await reserveUnique(tx, context, {
      kind,
      refId: id,
      previous: null,
      next: fields.name,
    });

    const now = Timestamp.fromDate(deps.clock.now());
    const doc = toStored(kind, {
      ...fields,
      nameLower: nameKey(fields.name),
      status: 'active',
      createdAt: now,
      createdBy: context.uid,
      updatedAt: now,
      version: 1,
    });
    commit();
    tx.create(ref, doc);
    const given = Object.keys(fields).filter((field) => field !== 'name');
    deps.writeAudit(tx, context, {
      action: `${kind}.created`,
      summary: `Added a ${NOUN[kind]}`,
      targetType: kind,
      targetId: id,
      metadata: auditMetadata(doc.name, { fields: given }),
      requestId,
    });
    return { id, created: true };
  });
}

/**
 * updateReferenceEntry (FR-REF-01, D-073): renames, and edits supplier contact details and
 * notes. Same versioning as updateCompany (D-058). A rename moves the uniqueness guard; an
 * archived entry can be edited too (its name stays reserved either way, D-072).
 */
export async function updateReferenceEntry(
  context: CompanyContext,
  input: UpdateInput,
  requestId: string,
  deps: ReferenceDataDeps = defaultDeps,
): Promise<UpdateReferenceEntryResult> {
  const { kind, id, changes } = input;
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const ref = referenceEntryRef(context, kind, id);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
    const current = parseEntry(kind, snapshot.data());

    const allowed = REFERENCE_FIELDS[kind] as readonly ReferenceField[];
    const fields = allowed.filter((field) => {
      const next = changes[field];
      return next !== undefined && (next ?? undefined) !== current[field];
    });
    if (fields.length === 0) return { version: current.version, changed: false };
    if (current.version !== input.expectedVersion) throw new AppError('STALE_VERSION');

    const renamed = fields.includes('name') && changes.name !== undefined;
    const commit = renamed
      ? await reserveUnique(tx, context, {
          kind,
          refId: id,
          previous: current.name,
          next: changes.name ?? current.name,
        })
      : () => undefined;

    const next: Record<string, unknown> = { ...current };
    for (const field of fields) {
      const value = changes[field];
      if (value === null) Reflect.deleteProperty(next, field);
      else next[field] = value;
    }
    const doc = toStored(kind, {
      ...next,
      nameLower: nameKey(next['name'] as string),
      updatedAt: Timestamp.fromDate(deps.clock.now()),
      version: current.version + 1,
    });
    commit();
    tx.set(ref, doc);
    deps.writeAudit(tx, context, {
      action: `${kind}.updated`,
      summary: `Updated a ${NOUN[kind]}`,
      targetType: kind,
      targetId: id,
      metadata: auditMetadata(doc.name, {
        fields,
        ...(renamed ? { nameFrom: current.name } : {}),
      }),
      requestId,
    });
    return { version: doc.version, changed: true };
  });
}

/**
 * archiveReferenceEntry / restoreReferenceEntry (FR-REF-04, D-072): there is no delete. Items
 * keep their references to an archived entry, and its name stays reserved. Restoring re-checks
 * the entry's own guard (and recreates it if it was lost). Repeating either is a no-op.
 */
export async function setReferenceEntryStatus(
  context: CompanyContext,
  input: Target,
  status: 'active' | 'archived',
  requestId: string,
  deps: ReferenceDataDeps = defaultDeps,
): Promise<ReferenceStatusResult> {
  const { kind, id } = input;
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const ref = referenceEntryRef(context, kind, id);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
    const current = parseEntry(kind, snapshot.data());
    if (current.status === status) return { changed: false };

    const commit =
      status === 'active'
        ? await reserveUnique(tx, context, { kind, refId: id, previous: null, next: current.name })
        : () => undefined;
    const doc = toStored(kind, {
      ...current,
      status,
      updatedAt: Timestamp.fromDate(deps.clock.now()),
      version: current.version + 1,
    });
    commit();
    tx.set(ref, doc);
    const verb = status === 'archived' ? 'Archived' : 'Restored';
    deps.writeAudit(tx, context, {
      action: `${kind}.${status === 'archived' ? 'archived' : 'restored'}`,
      summary: `${verb} a ${NOUN[kind]}`,
      targetType: kind,
      targetId: id,
      metadata: auditMetadata(doc.name),
      requestId,
    });
    return { changed: true };
  });
}
