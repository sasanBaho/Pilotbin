import {
  customFieldDocSchema,
  hasCapability,
  MAX_ACTIVE_CUSTOM_FIELDS,
  MAX_CUSTOM_FIELDS,
  nameKey,
  systemClock,
  type Clock,
  type CreateCustomFieldResult,
  type createCustomFieldInputSchema,
  type CustomFieldDoc,
  type CustomFieldStatusResult,
  type customFieldTargetSchema,
  type OptionInput,
  type UpdateCustomFieldResult,
  type updateCustomFieldInputSchema,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { runContendedTransaction } from '../../../core/transactions';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { customFieldRef, fieldInUse, readCustomFields } from '../repo/custom-field-repo';

type CreateInput = z.output<typeof createCustomFieldInputSchema>;
type UpdateInput = z.output<typeof updateCustomFieldInputSchema>;
type Target = z.output<typeof customFieldTargetSchema>;

export interface CustomFieldDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: CustomFieldDeps = { clock: systemClock, writeAudit };
const MAX_ORDER = 999;

async function reverify(tx: Transaction, context: CompanyContext, deps: CustomFieldDeps) {
  await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
}

/** Every field of the company, parsed; a malformed one is a server fault. */
async function allFields(tx: Transaction, context: CompanyContext) {
  return (await readCustomFields(tx, context, MAX_CUSTOM_FIELDS + 1)).map(({ id, data }) => {
    const parsed = customFieldDocSchema.safeParse(data);
    if (!parsed.success) throw new AppError('INTERNAL', 'custom_field_unreadable');
    return { id, field: parsed.data };
  });
}

/** Labels are unique ignoring case, archived fields included, like names (D-072, D-074). */
function assertLabelFree(
  fields: Array<{ id: string; field: CustomFieldDoc }>,
  label: string,
  selfId: string,
) {
  const holder = fields.find((f) => f.id !== selfId && nameKey(f.field.label) === nameKey(label));
  if (holder === undefined) return;
  throw new AppError(holder.field.status === 'archived' ? 'NAME_TAKEN_ARCHIVED' : 'NAME_TAKEN');
}

const activeCount = (fields: Array<{ field: CustomFieldDoc }>) =>
  fields.filter((f) => f.field.status === 'active').length;

function toStored(doc: Record<string, unknown>): CustomFieldDoc {
  const parsed = customFieldDocSchema.safeParse(doc);
  if (!parsed.success) throw new AppError('INVALID_INPUT');
  return parsed.data;
}

/**
 * createCustomField (FR-INV-07, D-072, D-074). Managers, and employees while "Add custom fields"
 * is on (`create_custom_fields`, D-131, D-135); a required field is managers only (D-134). Class
 * `write`.
 * At most 25 active and 100 in all; labels unique ignoring case; new fields go last.
 * Idempotent per requestId.
 */
export async function createCustomField(
  context: CompanyContext,
  input: CreateInput,
  requestId: string,
  deps: CustomFieldDeps = defaultDeps,
): Promise<CreateCustomFieldResult> {
  const id = deriveRequestDocId(context, 'customField', input.requestId);
  const { label, type, required, options, appliesTo } = input.field;
  // A required field changes Add item for everyone: managers only, whatever the "Add custom
  // fields" switch says (D-134). Refused before anything is read or written.
  if (required && !hasCapability(context.role, 'manage_catalog')) {
    throw new AppError('PERMISSION_DENIED', 'required_field_managers_only');
  }
  return runContendedTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const ref = customFieldRef(context, id);
    if ((await tx.get(ref)).exists) return { id, created: false };
    const fields = await allFields(tx, context);
    if (fields.length >= MAX_CUSTOM_FIELDS) throw new AppError('ENTRY_LIMIT_REACHED');
    if (activeCount(fields) >= MAX_ACTIVE_CUSTOM_FIELDS) throw new AppError('FIELD_LIMIT_REACHED');
    assertLabelFree(fields, label, id);

    const now = Timestamp.fromDate(deps.clock.now());
    const order = Math.min(MAX_ORDER, Math.max(-1, ...fields.map((f) => f.field.order)) + 1);
    const doc = toStored({
      label,
      type,
      ...(options === undefined ? {} : { options }),
      required,
      // D-115: stored only when sent; absent means "all".
      ...(appliesTo === undefined ? {} : { appliesTo }),
      order,
      status: 'active',
      createdAt: now,
      createdBy: context.uid,
      updatedAt: now,
      version: 1,
    });
    tx.create(ref, doc);
    deps.writeAudit(tx, context, {
      action: 'custom_field.created',
      summary: 'Added a custom field',
      targetType: 'custom_field',
      targetId: id,
      metadata: {
        label: doc.label,
        type: doc.type,
        required: doc.required,
        appliesTo: doc.appliesTo ?? 'all',
        ...(doc.options === undefined ? {} : { optionCount: doc.options.length }),
      },
      requestId,
    });
    return { id, created: true };
  });
}

/** What an option list change does, for the audit entry. */
function optionChanges(before: readonly OptionInput[], after: readonly OptionInput[]) {
  const old = new Map(before.map((o) => [o.id, o]));
  let added = 0;
  let renamed = 0;
  let archived = 0;
  let restored = 0;
  for (const option of after) {
    const was = old.get(option.id);
    if (was === undefined) added += 1;
    else {
      if (was.label !== option.label) renamed += 1;
      if (was.status !== option.status) {
        if (option.status === 'archived') archived += 1;
        else restored += 1;
      }
    }
  }
  return { added, renamed, archived, restored };
}

const sameOptions = (a: readonly OptionInput[] | undefined, b: readonly OptionInput[]) =>
  JSON.stringify(a?.map(({ id, label, status }) => [id, label, status])) ===
  JSON.stringify(b.map(({ id, label, status }) => [id, label, status]));

/**
 * updateCustomField (D-072, D-074, D-115): label, "required for new items", where it shows
 * (`appliesTo`; required only with "all"), and a select field's options. The type never changes. Options are never removed: every stored option must still be
 * listed (archive it instead), and a new option starts active. Items are not touched: they hold
 * field and option IDs, so renaming either keeps their values attached. Versioned like
 * updateCompany (D-058).
 */
export async function updateCustomField(
  context: CompanyContext,
  input: UpdateInput,
  requestId: string,
  deps: CustomFieldDeps = defaultDeps,
): Promise<UpdateCustomFieldResult> {
  const { id, changes } = input;
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const snapshot = await tx.get(customFieldRef(context, id));
    if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
    const parsed = customFieldDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'custom_field_unreadable');
    const current = parsed.data;

    const changed: Array<'label' | 'required' | 'options' | 'appliesTo'> = [];
    if (changes.label !== undefined && changes.label !== current.label) changed.push('label');
    if (changes.required !== undefined && changes.required !== current.required) {
      changed.push('required');
    }
    if (changes.appliesTo !== undefined && changes.appliesTo !== (current.appliesTo ?? 'all')) {
      changed.push('appliesTo');
    }
    if (changes.options !== undefined) {
      if (current.type !== 'select') throw new AppError('INVALID_INPUT');
      if (!sameOptions(current.options, changes.options)) changed.push('options');
    }
    if (changed.length === 0) return { version: current.version, changed: false };
    if (current.version !== input.expectedVersion) throw new AppError('STALE_VERSION');

    const before = current.options ?? [];
    const options = changes.options ?? before;
    if (changed.includes('options')) {
      const listed = new Set(options.map((o) => o.id));
      if (!before.every((o) => listed.has(o.id))) throw new AppError('INVALID_INPUT');
      const known = new Set(before.map((o) => o.id));
      if (options.some((o) => !known.has(o.id) && o.status !== 'active')) {
        throw new AppError('INVALID_INPUT');
      }
    }
    // D-115: required only on a field that is on all items, judged on the field as it would be.
    const required = changes.required ?? current.required;
    const appliesTo = changes.appliesTo ?? current.appliesTo;
    if (required && appliesTo === 'some') throw new AppError('INVALID_INPUT');
    const label = changes.label ?? current.label;
    if (changed.includes('label')) assertLabelFree(await allFields(tx, context), label, id);

    const doc = toStored({
      ...current,
      label,
      required,
      ...(appliesTo === undefined ? {} : { appliesTo }),
      ...(current.type === 'select' ? { options } : {}),
      updatedAt: Timestamp.fromDate(deps.clock.now()),
      version: current.version + 1,
    });
    tx.set(customFieldRef(context, id), doc);

    const metadata: Record<string, string | number | boolean> = {
      label: doc.label,
      changedFields: changed.join(','),
    };
    if (changed.includes('label')) metadata['labelFrom'] = current.label;
    if (changed.includes('required')) metadata['required'] = doc.required;
    if (changed.includes('appliesTo')) metadata['appliesTo'] = doc.appliesTo ?? 'all';
    if (changed.includes('options')) {
      const counts = optionChanges(before, options);
      metadata['optionsAdded'] = counts.added;
      metadata['optionsRenamed'] = counts.renamed;
      metadata['optionsArchived'] = counts.archived;
      metadata['optionsRestored'] = counts.restored;
    }
    deps.writeAudit(tx, context, {
      action: 'custom_field.updated',
      summary: 'Updated a custom field',
      targetType: 'custom_field',
      targetId: id,
      metadata,
      requestId,
    });
    return { version: doc.version, changed: true };
  });
}

/**
 * archiveCustomField / restoreCustomField (D-072): items keep an archived field's values, hidden
 * until it is restored. Restoring is refused at 25 active fields. Repeating either is a no-op.
 */
export async function setCustomFieldStatus(
  context: CompanyContext,
  input: Target,
  status: 'active' | 'archived',
  requestId: string,
  deps: CustomFieldDeps = defaultDeps,
): Promise<CustomFieldStatusResult> {
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const snapshot = await tx.get(customFieldRef(context, input.id));
    if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
    const parsed = customFieldDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'custom_field_unreadable');
    const current = parsed.data;
    if (current.status === status) return { changed: false };
    if (
      status === 'active' &&
      activeCount(await allFields(tx, context)) >= MAX_ACTIVE_CUSTOM_FIELDS
    ) {
      throw new AppError('FIELD_LIMIT_REACHED');
    }
    const doc = toStored({
      ...current,
      status,
      updatedAt: Timestamp.fromDate(deps.clock.now()),
      version: current.version + 1,
    });
    tx.set(customFieldRef(context, input.id), doc);
    deps.writeAudit(tx, context, {
      action: status === 'archived' ? 'custom_field.archived' : 'custom_field.restored',
      summary: status === 'archived' ? 'Archived a custom field' : 'Restored a custom field',
      targetType: 'custom_field',
      targetId: input.id,
      metadata: { label: doc.label },
      requestId,
    });
    return { changed: true };
  });
}

/**
 * deleteCustomField (D-210): removes a field for good, only while no item, archived ones
 * included, has a value for it (`FIELD_IN_USE` otherwise; the manager archives it instead). Item
 * writes read the company's fields in their own transactions, so an item can't gain a value for
 * the field while it is being deleted. Its label is free again afterwards.
 */
export async function deleteCustomField(
  context: CompanyContext,
  input: Target,
  requestId: string,
  deps: CustomFieldDeps = defaultDeps,
): Promise<CustomFieldStatusResult> {
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const ref = customFieldRef(context, input.id);
    const snapshot = await tx.get(ref);
    if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
    const parsed = customFieldDocSchema.safeParse(snapshot.data());
    if (!parsed.success) throw new AppError('INTERNAL', 'custom_field_unreadable');
    if (await fieldInUse(tx, context, input.id)) throw new AppError('FIELD_IN_USE');
    tx.delete(ref);
    deps.writeAudit(tx, context, {
      action: 'custom_field.deleted',
      summary: 'Deleted a custom field',
      targetType: 'custom_field',
      targetId: input.id,
      metadata: { label: parsed.data.label, type: parsed.data.type },
      requestId,
    });
    return { changed: true };
  });
}
