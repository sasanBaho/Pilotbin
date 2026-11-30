import {
  categoryDocSchema,
  companyDocSchema,
  customFieldDocSchema,
  customValuesProblems,
  resolveCapability,
  initialMovementId,
  isLowStock,
  itemDocSchema,
  keepArchivedValues,
  locationDocSchema,
  MAX_CUSTOM_FIELDS,
  MAX_UNITS,
  nameKey,
  nameWords,
  sameCustomValue,
  supplierDocSchema,
  systemClock,
  type Clock,
  type CreateItemResult,
  type createItemInputSchema,
  type CustomValueInput,
  type EmployeeSwitches,
  type FieldWithId,
  type ItemDoc,
  type ItemStatusResult,
  type itemTargetSchema,
  type ReferenceKind,
  type Unit,
  type UnitChoice,
  type UpdateItemResult,
  type updateItemInputSchema,
  usageOf,
} from '@pilotbin/shared';
import { FieldValue, Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { runContendedTransaction } from '../../../core/transactions';
import { writeAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { assertWithinLimit, readPlanLimitsInTransaction } from '../../../core/plan-limits';
import { reserveUnique } from '../../../core/uniqueness';
import { readUsageInTransaction, writeUsage } from '../../../core/usage';
import { readCustomFields } from '../../catalog/repo/custom-field-repo';
import { referenceEntryRef } from '../../catalog/repo/reference-repo';
import { companyRef, itemRef } from '../repo/item-repo';
import { createMovement, readItemMovements } from '../repo/movement-repo';
import { assertNotOnOrder, closeForArchive, readOpenRestock } from '../../restock/service/restock';
import { CLEAR_CONFIRM_FIELDS, readItemRequest, writeArchived } from './confirm-requests';
import { replanAfterCostAdded } from './cost-added';
import { assertMayWriteCost, costChange, readCostState, writeCost } from './item-costs';

type CreateInput = z.output<typeof createItemInputSchema>;
type UpdateInput = z.output<typeof updateItemInputSchema>;
type Target = z.output<typeof itemTargetSchema>;

export interface ItemDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: ItemDeps = { clock: systemClock, writeAudit };
const noop = () => undefined;

/** The access re-check (D-135); returns the company's employee switches. */
function reverify(tx: Transaction, context: CompanyContext, deps: ItemDeps) {
  return reverifyAccessInTransaction(tx, context, 'write', deps.clock);
}

/**
 * What an employee may change with "Edit item details" on (D-135 §3): details, and the stock
 * levels only while "Set low-stock levels" is on too. Never the unit or decimals (FR-INV-09);
 * the quantity is never changed here at all.
 */
const EMPLOYEE_DETAIL_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'sku',
  'description',
  'orderLink',
  'categoryId',
  'supplierId',
  'locationId',
  'custom',
]);
// "Reorder up to" is no longer taken at all (D-136 §6): stored values stay, untouched.
const LEVEL_FIELDS: ReadonlySet<string> = new Set(['minQuantity']);

const nameOf = (context: CompanyContext) => (context.displayName ?? '').slice(0, 80);

// Reads -----------------------------------------------------------------------------------------

async function readItem(tx: Transaction, context: CompanyContext, id: string) {
  const snapshot = await tx.get(itemRef(context, id));
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  const parsed = itemDocSchema.safeParse(snapshot.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'item_unreadable');
  return parsed.data;
}

async function readUnits(tx: Transaction, context: CompanyContext): Promise<Unit[]> {
  const snapshot = await tx.get(companyRef(context));
  const parsed = companyDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
  return parsed.data.settings.units;
}

/**
 * The unit an item gets (FR-INV-03a, D-049, D-071). A label from the list is used as stored; an
 * "Other" label matching a unit ignoring case uses that unit. A new one is added to the list in
 * the same transaction, refused at the 100-unit cap.
 */
function resolveUnit(units: readonly Unit[], choice: UnitChoice): { label: string; add?: Unit } {
  const label = 'label' in choice ? choice.label : choice.other.label;
  const existing = units.find((u) => u.label.toLowerCase() === label.toLowerCase());
  if (existing !== undefined) return { label: existing.label };
  if ('label' in choice) throw new AppError('INVALID_INPUT');
  if (units.length >= MAX_UNITS) throw new AppError('UNIT_LIMIT_REACHED');
  return { label, add: { label, precision: choice.other.precision } };
}

const REFERENCE_SCHEMAS = {
  category: categoryDocSchema,
  supplier: supplierDocSchema,
  location: locationDocSchema,
} as const;

/** A newly picked category, supplier or location must exist in the company and be active. */
async function assertPickable(
  tx: Transaction,
  context: CompanyContext,
  kind: ReferenceKind,
  id: string,
) {
  const snapshot = await tx.get(referenceEntryRef(context, kind, id));
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  const parsed = REFERENCE_SCHEMAS[kind].safeParse(snapshot.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'reference_entry_unreadable');
  if (parsed.data.status !== 'active') throw new AppError('ENTRY_ARCHIVED');
}

async function readFields(tx: Transaction, context: CompanyContext): Promise<FieldWithId[]> {
  return (await readCustomFields(tx, context, MAX_CUSTOM_FIELDS)).map(({ id, data }) => {
    const parsed = customFieldDocSchema.safeParse(data);
    if (!parsed.success) throw new AppError('INTERNAL', 'custom_field_unreadable');
    return { id, field: parsed.data };
  });
}

/** Form values to stored values: `{ date }` becomes a Timestamp, for date fields only. */
function toStoredCustom(
  fields: readonly FieldWithId[],
  input: Readonly<Record<string, CustomValueInput>>,
): Record<string, unknown> {
  const types = new Map(fields.map((f) => [f.id, f.field.type]));
  return Object.fromEntries(
    Object.entries(input).map(([id, value]): [string, unknown] => {
      if (typeof value !== 'object') return [id, value];
      if (types.get(id) !== 'date') throw new AppError('INVALID_INPUT');
      return [id, Timestamp.fromMillis(value.date)];
    }),
  );
}

function assertCustomValues(
  fields: readonly FieldWithId[],
  previous: Readonly<Record<string, unknown>> | null,
  next: Readonly<Record<string, unknown>>,
) {
  const problems = customValuesProblems(fields, previous, next);
  if (Object.keys(problems).length > 0) throw new AppError('INVALID_INPUT', 'custom_values');
}

function toStoredItem(doc: Record<string, unknown>): ItemDoc {
  const parsed = itemDocSchema.safeParse(doc);
  if (!parsed.success) throw new AppError('INVALID_INPUT');
  return parsed.data;
}

/**
 * A unit added through "Other" gets its own audit entry, so the log says who grew the company's
 * unit list (D-077): any member can, when creating an item.
 */
function auditUnitAdded(
  tx: Transaction,
  context: CompanyContext,
  unit: Unit,
  requestId: string,
  deps: ItemDeps,
) {
  deps.writeAudit(tx, context, {
    action: 'unit.added',
    summary: 'Added a unit',
    targetType: 'unit',
    metadata: { unit: unit.label, precision: unit.precision },
    requestId,
  });
}

/** FR-LOW-01, D-083: the shared rule, so the item and the stock service never disagree. */
const lowStockOf = isLowStock;

// Create ----------------------------------------------------------------------------------------

/**
 * createItem (FR-INV-01..04, D-072, D-075, D-077). Any member (`create_items`); a minimum needs
 * `configure_stock_levels`, a unit cost `manage_item_costs` (managers only, D-136). Class `write`.
 * One transaction writes the item, its initial movement (always, even at quantity 0), `itemCount +
 * 1` within `maxItems`, the SKU guard, any "Other" unit, and the cost with its first history entry
 * (so Duplicate copies a manager's cost in the same save). The ID comes from (company, acting
 * user, requestId): the same person's retry returns the first item; nobody else's request can
 * name it.
 */
export async function createItem(
  context: CompanyContext,
  input: CreateInput,
  requestId: string,
  deps: ItemDeps = defaultDeps,
): Promise<CreateItemResult> {
  const id = deriveRequestDocId(context, 'item', input.requestId);
  const item = input.item;
  return runContendedTransaction(async (tx) => {
    const switches = await reverify(tx, context, deps);
    assertMayWriteCost(context, item.unitCost);
    if ((await tx.get(itemRef(context, id))).exists) return { id, created: false };
    // Stock levels need configure_stock_levels: managers, and employees while "Set low-stock
    // levels" is on (D-131, D-135). Refused, not ignored, so a form never believes a level was
    // saved.
    if (
      !resolveCapability(context.role, 'configure_stock_levels', switches) &&
      item.minQuantity !== null
    ) {
      throw new AppError('STOCK_LEVELS_MANAGERS_ONLY');
    }
    const limits = await readPlanLimitsInTransaction(tx, context);
    const usage = await readUsageInTransaction(tx, context);
    assertWithinLimit(limits, 'maxItems', usage.itemCount);
    const units = await readUnits(tx, context);
    const unit = resolveUnit(units, item.unit);
    if (item.categoryId !== null) await assertPickable(tx, context, 'category', item.categoryId);
    if (item.supplierId !== null) await assertPickable(tx, context, 'supplier', item.supplierId);
    if (item.locationId !== null) await assertPickable(tx, context, 'location', item.locationId);
    const fields = await readFields(tx, context);
    const custom = toStoredCustom(fields, item.custom);
    assertCustomValues(fields, null, custom);
    const cost = item.unitCost === undefined ? null : await readCostState(tx, context, id);
    const commitSku =
      item.sku === undefined
        ? noop
        : await reserveUnique(tx, context, {
            kind: 'sku',
            refId: id,
            previous: null,
            next: item.sku,
          });

    const now = Timestamp.fromDate(deps.clock.now());
    const doc = toStoredItem({
      name: item.name,
      nameLower: nameKey(item.name),
      nameWords: nameWords(item.name),
      ...(item.sku === undefined ? {} : { sku: item.sku, skuLower: nameKey(item.sku) }),
      ...(item.description === undefined ? {} : { description: item.description }),
      ...(item.orderLink === undefined ? {} : { orderLink: item.orderLink }),
      categoryId: item.categoryId,
      supplierId: item.supplierId,
      locationId: item.locationId,
      custom,
      unit: unit.label,
      precision: item.precision,
      quantity: item.quantity,
      minQuantity: item.minQuantity,
      lowStock: lowStockOf(item.quantity, item.minQuantity),
      status: 'active',
      procurement: { state: 'none' },
      lastMovementAt: now,
      usageFrom: now,
      createdAt: now,
      createdBy: context.uid,
      createdByName: nameOf(context),
      updatedAt: now,
      updatedBy: context.uid,
      version: 1,
    });

    commitSku();
    if (unit.add !== undefined) {
      // Only the unit list: a settings save racing this one never loses either change (D-075).
      tx.update(companyRef(context), { 'settings.units': [...units, unit.add] });
      auditUnitAdded(tx, context, unit.add, requestId, deps);
    }
    tx.create(itemRef(context, id), doc);
    createMovement(tx, context, initialMovementId(id), {
      itemId: id,
      itemName: doc.name,
      unit: doc.unit,
      previousQuantity: 0,
      newQuantity: doc.quantity,
      delta: doc.quantity,
      source: { type: 'initial' },
      performedBy: context.uid,
      performedByName: nameOf(context),
      requestId: input.requestId,
      // The starting quantity counts in neither Used nor Received (D-101).
      usage: usageOf({ delta: doc.quantity, source: { type: 'initial' } }, now),
      createdAt: now,
    });
    writeUsage(tx, context, { ...usage, itemCount: usage.itemCount + 1 });
    const change = cost === null ? null : costChange(cost, item.unitCost ?? null);
    if (cost !== null && change !== null) {
      writeCost(
        tx,
        context,
        {
          itemId: id,
          itemName: doc.name,
          state: cost,
          next: item.unitCost ?? null,
          change,
          now,
          requestId,
        },
        deps,
      );
    }
    deps.writeAudit(tx, context, {
      action: 'item.created',
      summary: 'Added an item',
      targetType: 'item',
      targetId: id,
      metadata: {
        name: doc.name,
        ...(doc.sku === undefined ? {} : { sku: doc.sku }),
        unit: doc.unit,
        quantity: doc.quantity,
        ...(unit.add === undefined ? {} : { unitAdded: true }),
        // Never the address itself (D-097): only that there is one.
        ...(doc.orderLink === undefined ? {} : { orderLink: 'added' }),
      },
      requestId,
    });
    return { id, created: true };
  });
}

// Update ----------------------------------------------------------------------------------------

/**
 * An employee's edit (D-135 §3): only detail fields, and levels with "Set low-stock levels" on.
 * Anything else that would change refuses the whole call, as a permission denial, with nothing
 * written. Managers may change everything here.
 */
function assertMayChange(
  context: CompanyContext,
  switches: EmployeeSwitches,
  changed: readonly string[],
): void {
  if (context.role === 'manager') return;
  for (const field of changed) {
    if (EMPLOYEE_DETAIL_FIELDS.has(field)) continue;
    if (LEVEL_FIELDS.has(field)) {
      if (resolveCapability(context.role, 'configure_stock_levels', switches)) continue;
      throw new AppError('STOCK_LEVELS_MANAGERS_ONLY');
    }
    throw new AppError('PERMISSION_DENIED', `employee_field_${field}`);
  }
}

type Field = keyof UpdateInput['changes'];
const OPTIONAL: readonly Field[] = ['sku', 'description', 'orderLink'];

/**
 * Whether stock has been recorded in the item's unit (FR-INV-09, D-075): any movement after the
 * initial one, or an initial one that wasn't 0. Reads at most two movements.
 */
async function stockRecorded(
  tx: Transaction,
  context: CompanyContext,
  id: string,
  quantity: number,
) {
  const movements = await readItemMovements(tx, context, id, 2);
  if (movements.length === 0) return quantity !== 0;
  if (movements.length > 1) return true;
  const [only] = movements;
  return only?.source.type !== 'initial' || only.newQuantity !== 0;
}

/**
 * updateItem (D-058, D-072, D-075). Refused on an archived item (ITEM_ARCHIVED: restore it
 * first). Versioned; writes only the fields that change (never `quantity`, which only the stock
 * service changes), recomputing `lowStock` from the quantity read in the same transaction. A new
 * SKU moves the guard; a newly picked reference must be active; a unit change after recorded
 * stock needs `confirmUnitChange`; archived custom fields keep their values. `unitCost` (managers
 * only, D-136): a number sets it, `null` clears it, missing leaves it alone; a cost change alone
 * still bumps the item's version, so an open form sees the edit.
 */
export async function updateItem(
  context: CompanyContext,
  input: UpdateInput,
  requestId: string,
  deps: ItemDeps = defaultDeps,
): Promise<UpdateItemResult> {
  const { id, changes } = input;
  // Set by the attempt that commits: a cost added to an item that had none (D-195).
  const after = { costAdded: false };
  const result = await db().runTransaction(async (tx) => {
    after.costAdded = false;
    const switches = await reverify(tx, context, deps);
    assertMayWriteCost(context, changes.unitCost);
    const current = await readItem(tx, context, id);
    if (current.status === 'archived') throw new AppError('ITEM_ARCHIVED');

    const units = changes.unit === undefined ? [] : await readUnits(tx, context);
    const unit = changes.unit === undefined ? undefined : resolveUnit(units, changes.unit);
    const fields = changes.custom === undefined ? [] : await readFields(tx, context);
    const custom =
      changes.custom === undefined
        ? undefined
        : keepArchivedValues(fields, current.custom, toStoredCustom(fields, changes.custom));

    const next: Record<string, unknown> = {};
    const plain: Field[] = [
      'name',
      'sku',
      'description',
      'orderLink',
      'categoryId',
      'supplierId',
      'locationId',
      'precision',
      'minQuantity',
    ];
    for (const field of plain) {
      const value = changes[field];
      if (value === undefined) continue;
      const stored = (current as Record<string, unknown>)[field];
      const normalized = value === null && OPTIONAL.includes(field) ? undefined : value;
      if (normalized !== stored) next[field] = normalized;
    }
    if (unit !== undefined && unit.label !== current.unit) next['unit'] = unit.label;
    if (custom !== undefined) {
      const keys = new Set([...Object.keys(custom), ...Object.keys(current.custom)]);
      if ([...keys].some((key) => !sameCustomValue(custom[key], current.custom[key]))) {
        next['custom'] = custom;
      }
    }
    const changed = Object.keys(next);
    const cost = changes.unitCost === undefined ? null : await readCostState(tx, context, id);
    const nextCost = changes.unitCost ?? null;
    const change = cost === null ? null : costChange(cost, nextCost);
    if (changed.length === 0 && change === null) {
      return { version: current.version, changed: false };
    }
    after.costAdded = change === 'added';
    assertMayChange(context, switches, changed);
    if (current.version !== input.expectedVersion) throw new AppError('STALE_VERSION');

    for (const kind of ['category', 'supplier', 'location'] as const) {
      const ref = next[`${kind}Id`];
      if (typeof ref === 'string') await assertPickable(tx, context, kind, ref);
    }
    if (custom !== undefined && 'custom' in next) {
      assertCustomValues(fields, current.custom, custom);
    }
    const unitChanged = 'unit' in next;
    if (
      unitChanged &&
      input.confirmUnitChange !== true &&
      (await stockRecorded(tx, context, id, current.quantity))
    ) {
      throw new AppError('UNIT_CHANGE_NEEDS_CONFIRMATION');
    }
    const commitSku =
      'sku' in next
        ? await reserveUnique(tx, context, {
            kind: 'sku',
            refId: id,
            previous: current.sku ?? null,
            next: (next['sku'] as string | undefined) ?? null,
          })
        : noop;

    const now = Timestamp.fromDate(deps.clock.now());
    const merged: Record<string, unknown> = { ...current, ...next };
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) Reflect.deleteProperty(merged, key);
    }
    const sku = merged['sku'] as string | undefined;
    // The SKU key goes with the SKU: recomputed below, or gone when the SKU is cleared.
    Reflect.deleteProperty(merged, 'skuLower');
    const minQuantity = merged['minQuantity'] as number | null;
    const doc = toStoredItem({
      ...merged,
      nameLower: nameKey(merged['name'] as string),
      nameWords: nameWords(merged['name'] as string),
      ...(sku === undefined ? {} : { skuLower: nameKey(sku) }),
      lowStock: lowStockOf(current.quantity, minQuantity),
      updatedAt: now,
      updatedBy: context.uid,
      version: current.version + 1,
    });

    // Only what changed (plus its derived fields); quantity is never written here.
    const patch: Record<string, unknown> = {
      updatedAt: now,
      updatedBy: context.uid,
      version: doc.version,
      lowStock: doc.lowStock,
    };
    for (const key of changed) {
      patch[key] = next[key] === undefined ? FieldValue.delete() : next[key];
    }
    if ('name' in next) {
      patch['nameLower'] = doc.nameLower;
      patch['nameWords'] = doc.nameWords;
    }
    if ('sku' in next) patch['skuLower'] = doc.skuLower ?? FieldValue.delete();

    commitSku();
    if (unit?.add !== undefined) {
      tx.update(companyRef(context), { 'settings.units': [...units, unit.add] });
      auditUnitAdded(tx, context, unit.add, requestId, deps);
    }
    tx.update(itemRef(context, id), patch);
    if (cost !== null && change !== null) {
      writeCost(
        tx,
        context,
        { itemId: id, itemName: doc.name, state: cost, next: nextCost, change, now, requestId },
        deps,
      );
    }
    if (changed.length === 0) return { version: doc.version, changed: true };

    const metadata: Record<string, string | number | boolean | null> = {
      name: doc.name,
      changedFields: changed.join(','),
    };
    if ('name' in next) metadata['nameFrom'] = current.name;
    if ('sku' in next) {
      metadata['skuFrom'] = current.sku ?? null;
      metadata['skuTo'] = doc.sku ?? null;
    }
    if ('orderLink' in next) {
      // Never the address (D-097): whether it was added, changed or removed.
      metadata['orderLink'] =
        current.orderLink === undefined
          ? 'added'
          : doc.orderLink === undefined
            ? 'removed'
            : 'changed';
    }
    if (unitChanged) {
      metadata['unitFrom'] = current.unit;
      metadata['unitTo'] = doc.unit;
      if (input.confirmUnitChange === true) metadata['unitChangeConfirmed'] = true;
      if (unit?.add !== undefined) metadata['unitAdded'] = true;
    }
    deps.writeAudit(tx, context, {
      action: 'item.updated',
      summary: 'Updated an item',
      targetType: 'item',
      targetId: id,
      metadata,
      requestId,
    });
    return { version: doc.version, changed: true };
  });
  // The first-cost rule (D-195, 2026-11-16): the item's changes made without a cost are priced
  // at this one now. After the save, never undoing it; a failure is logged and the backfill
  // puts it right.
  if (after.costAdded) await replanAfterCostAdded(context, id);
  return result;
}

// Archive and restore ---------------------------------------------------------------------------

/**
 * archiveItem / restoreItem (FR-INV-08, D-072, D-075). Archiving also takes the item out of its
 * open confirm request (D-093): archived there, the request counting down (done at 0), and the
 * item's two request fields removed. It cancels the item's pending low-stock report
 * (`item_archived`, D-125) and clears its `procurement`; an item on order is refused
 * (ITEM_ON_ORDER) and nothing is written. `itemCount` counts active items: archive
 * takes one off (never below 0: that is a server fault, INTERNAL, nothing written), restore adds
 * one within `maxItems`. Archive keeps the SKU guard; restore re-checks it and recreates it only
 * if no other item holds the SKU (else SKU_TAKEN). Repeating either is a no-op.
 */
export async function setItemStatus(
  context: CompanyContext,
  input: Target,
  status: 'active' | 'archived',
  requestId: string,
  deps: ItemDeps = defaultDeps,
): Promise<ItemStatusResult> {
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const current = await readItem(tx, context, input.id);
    if (current.status === status) return { changed: false };
    const usage = await readUsageInTransaction(tx, context);
    // Archiving takes the item out of its open confirm request (D-093), in this transaction.
    const request =
      status === 'archived' ? await readItemRequest(tx, context, input.id, current) : null;
    // ...and cancels its pending low-stock report; an item on order isn't archived (D-125).
    const restock = status === 'archived' ? await readOpenRestock(tx, context, current) : null;
    assertNotOnOrder(restock);
    let commitSku: () => void = noop;
    if (status === 'archived') {
      if (usage.itemCount < 1) throw new AppError('INTERNAL', 'item_count_underflow');
    } else {
      assertWithinLimit(
        await readPlanLimitsInTransaction(tx, context),
        'maxItems',
        usage.itemCount,
      );
      if (current.sku !== undefined) {
        try {
          commitSku = await reserveUnique(tx, context, {
            kind: 'sku',
            refId: input.id,
            previous: null,
            next: current.sku,
          });
        } catch (error) {
          if (error instanceof AppError && error.code === 'SKU_TAKEN_ARCHIVED') {
            throw new AppError('SKU_TAKEN');
          }
          throw error;
        }
      }
    }

    const now = Timestamp.fromDate(deps.clock.now());
    commitSku();
    tx.update(itemRef(context, input.id), {
      status,
      updatedAt: now,
      updatedBy: context.uid,
      version: current.version + 1,
      ...(request === null ? {} : CLEAR_CONFIRM_FIELDS),
      ...(status === 'archived' && current.procurement.state !== 'none'
        ? { procurement: { state: 'none' } }
        : {}),
    });
    if (request !== null) writeArchived(tx, context, request, input.id, now);
    closeForArchive(tx, context, restock, { requestId, now }, deps);
    writeUsage(tx, context, {
      ...usage,
      itemCount: usage.itemCount + (status === 'archived' ? -1 : 1),
    });
    deps.writeAudit(tx, context, {
      action: status === 'archived' ? 'item.archived' : 'item.restored',
      summary: status === 'archived' ? 'Archived an item' : 'Restored an item',
      targetType: 'item',
      targetId: input.id,
      metadata: { name: current.name, ...(current.sku === undefined ? {} : { sku: current.sku }) },
      requestId,
    });
    return { changed: true };
  });
}
