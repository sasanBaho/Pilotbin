import { sameCustomValue, type FieldWithId } from '../inventory/custom-values';
import { addQuantities, type Precision } from '../quantity/precision';
import type { Unit } from '../schemas/common';
import {
  MAX_REFERENCE_ENTRIES,
  REFERENCE_KINDS,
  type ReferenceKind,
} from '../schemas/reference-data';
import { nameKey, type ItemDoc } from '../schemas/inventory';
import type { RowProblem } from './problems';
import type { ImportCustomValue, ImportNumber, NormalizedImportRow } from './row';
import {
  customFieldIdOf,
  customTarget,
  IMPORT_TARGET_LABELS,
  type ImportFieldTarget,
  type ImportMapping,
  type ImportOptions,
  type ImportTarget,
} from './targets';

/** An existing item the preview may match (§6): with its ID and its unit cost (D-136). */
export interface ImportExistingItem {
  id: string;
  item: ItemDoc;
  unitCostMinor: number | null;
}

/** A category, supplier or location the preview may name. */
export interface ImportReference {
  id: string;
  name: string;
  status: 'active' | 'archived';
}

export interface ImportClassifyContext {
  options: ImportOptions;
  mapping: ImportMapping;
  /** Each column's name as the screens show it (`columnNames`). */
  columns: readonly string[];
  units: readonly Unit[];
  /** The company's custom fields (active ones are read; required ones apply to new items). */
  fields: readonly FieldWithId[];
  allowNegativeStock: boolean;
  /** The items the rows can match: by SKU (`skuLower`) and by name (`nameLower`). */
  existing: readonly ImportExistingItem[];
  references: Readonly<Record<ReferenceKind, readonly ImportReference[]>>;
  /** How many entries of each kind exist, archived included: the 500 cap counts them all (D-073). */
  referenceCounts: Readonly<Record<ReferenceKind, number>>;
}

export type ImportOutcome = 'new' | 'updated' | 'unchanged' | 'problem';
export type ImportDiffValue = string | number | boolean | null;

/**
 * One line of a row's diff (§6, §14): "Quantity 12 → 20", "Supplier — → Acme". `from` is null
 * for nothing (and for every field of a new item). A unit cost is in minor units; the screen
 * formats it in the company's currency. Custom fields use their target, `custom:<fieldId>`.
 */
export type ImportChange =
  | { field: 'quantity'; mode: 'set'; from: number; to: number }
  | { field: 'quantity'; mode: 'add'; from: number; add: number; to: number }
  | { field: Exclude<ImportTarget, 'quantity'>; from: ImportDiffValue; to: ImportDiffValue };

export type ImportRefWrite = { id: string } | { create: string };

/**
 * What a row writes when imported (slices 4–5): a new item's every value, or an update's changed
 * ones only. References are an existing ID or a name to create. The quantity is a target (`set`)
 * or an amount to add (`add`) on the quantity at the time of the commit.
 */
export interface ImportWrite {
  name?: string;
  sku?: string;
  description?: string;
  orderLink?: string;
  unit?: string;
  precision?: Precision;
  minQuantity?: number;
  unitCostMinor?: number;
  refs: Partial<Record<ReferenceKind, ImportRefWrite>>;
  custom: Record<string, ImportCustomValue['value']>;
  quantity?: { mode: 'set'; to: number } | { mode: 'add'; add: number };
}

export interface ClassifiedImportRow {
  rowNo: number;
  outcome: ImportOutcome;
  /** No change because existing items are skipped (§6: "Skipped: already exists"). */
  skipped?: true;
  /** The matched item, and what it was at the preview (§6: the commit compares them). */
  itemId?: string;
  baseVersion?: number;
  baseQuantity?: number;
  changes: ImportChange[];
  /** New and Updated rows only. */
  write?: ImportWrite;
  problems: RowProblem[];
}

export interface ImportSummary {
  new: number;
  updated: number;
  unchanged: number;
  problem: number;
  /** Names to create, by kind, in file order ("3 new suppliers will be added"). */
  newReferences: Record<ReferenceKind, string[]>;
  /** Existing items whose stock changes (§7's confirm sheet); new items' starting stock is apart. */
  quantityChanges: number;
}

const REF_FIELD = {
  category: 'categoryId',
  supplier: 'supplierId',
  location: 'locationId',
} as const satisfies Record<ReferenceKind, keyof ItemDoc>;

const fits = (number: ImportNumber, precision: number) => number.decimals <= precision;

const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const millisOf = (value: unknown): number | undefined =>
  typeof value === 'object' && value !== null && 'toMillis' in value
    ? (value as { toMillis(): number }).toMillis()
    : undefined;

/**
 * Classifies every row (§6) as New, Updated, No change or Problem, with its diff and what it
 * would write. Nothing is written here; this is the preview's logic, the same on any server.
 *
 * - **Matching:** by SKU when the row has one; otherwise by name, or by name also when matching by
 *   name. Two active items with the name: a Problem, never a guess. An archived match: a Problem.
 * - **Duplicates in the file** (the same SKU, or the same name without a SKU): every copy is a
 *   Problem; the first row never wins.
 * - **Blank cells keep what's there** (§5.4): only values in the row are compared and written.
 * - **Units and decimals never change on an existing item.**
 * - **Quantities:** `set` replaces, `add` adds (0 or more), `ignore` never reads them; nothing has a
 *   default (the options say which).
 * - **Unknown names** follow `unknownRefs`; created names are capped at 500 a kind, archived ones
 *   included.
 */
export function classifyImportRows(
  rows: readonly NormalizedImportRow[],
  context: ImportClassifyContext,
): { rows: ClassifiedImportRow[]; summary: ImportSummary } {
  const { options } = context;
  const bySku = new Map<string, ImportExistingItem>();
  const byName = new Map<string, ImportExistingItem[]>();
  for (const entry of context.existing) {
    if (entry.item.sku !== undefined)
      bySku.set(entry.item.skuLower ?? nameKey(entry.item.sku), entry);
    const named = byName.get(entry.item.nameLower) ?? [];
    named.push(entry);
    byName.set(entry.item.nameLower, named);
  }
  const refsByKey = Object.fromEntries(
    REFERENCE_KINDS.map((kind) => [
      kind,
      new Map(context.references[kind].map((ref) => [nameKey(ref.name), ref])),
    ]),
  ) as Record<ReferenceKind, Map<string, ImportReference>>;
  const refName = (kind: ReferenceKind, id: string | null) =>
    id === null ? null : (context.references[kind].find((ref) => ref.id === id)?.name ?? null);

  const fieldLabel = (fieldId: string) =>
    context.fields.find((f) => f.id === fieldId)?.field.label ?? fieldId;
  /** The column a problem is about, as the screens name it; the target's name when unmapped. */
  const columnOf = (target: ImportTarget) => {
    const column = context.mapping[target];
    const named = column === undefined ? undefined : context.columns[column];
    if (named !== undefined) return named;
    const fieldId = customFieldIdOf(target);
    return fieldId === undefined
      ? IMPORT_TARGET_LABELS[target as ImportFieldTarget]
      : fieldLabel(fieldId);
  };

  // Duplicates in the file (§6): every copy is a Problem, naming the others.
  const keyOf = (row: NormalizedImportRow) =>
    row.values.sku !== undefined
      ? `sku:${nameKey(row.values.sku)}`
      : row.values.name !== undefined
        ? `name:${nameKey(row.values.name)}`
        : undefined;
  const copies = new Map<string, number[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key !== undefined) copies.set(key, [...(copies.get(key) ?? []), row.rowNo]);
  }

  const classified = rows.map((row): ClassifiedImportRow => {
    const problems: RowProblem[] = [...row.problems];
    const v = row.values;
    const key = keyOf(row);
    const same = key === undefined ? [] : (copies.get(key) ?? []);
    if (same.length > 1) {
      // Which key the copies share, and this row's value as written (D-159: "Same SKU (GL-1)").
      const bySku = row.values.sku !== undefined;
      problems.push({
        code: 'ROW_DUPLICATE_IN_FILE',
        rows: same.filter((n) => n !== row.rowNo),
        reason: bySku ? 'sku' : 'name',
        value: (bySku ? row.values.sku : row.values.name) ?? '',
      });
    }
    const problem = (): ClassifiedImportRow => ({
      rowNo: row.rowNo,
      outcome: 'problem',
      changes: [],
      problems,
    });

    // Matching (FR-IMP-05).
    let match: ImportExistingItem | undefined;
    if (v.sku !== undefined) match = bySku.get(nameKey(v.sku));
    if (
      match === undefined &&
      v.name !== undefined &&
      (options.matchKey === 'name' || v.sku === undefined)
    ) {
      const named = byName.get(nameKey(v.name)) ?? [];
      const active = named.filter((entry) => entry.item.status === 'active');
      if (active.length > 1) {
        problems.push({ code: 'ROW_AMBIGUOUS_NAME', value: v.name, count: active.length });
        return problem();
      }
      match = active[0] ?? named[0];
    }
    if (match !== undefined && match.item.status === 'archived') {
      problems.push({ code: 'ROW_ITEM_ARCHIVED' });
      return problem();
    }

    if (match !== undefined) {
      if (options.existing === 'fail') problems.push({ code: 'ROW_EXISTS' });
      if (problems.length > 0) return problem();
      if (options.existing === 'skip') {
        return {
          rowNo: row.rowNo,
          outcome: 'unchanged',
          skipped: true,
          itemId: match.id,
          changes: [],
          problems,
        };
      }
      return update(row, match, problems);
    }
    if (!options.createNew) {
      problems.push({ code: 'ROW_NO_MATCH' });
      return problem();
    }
    return create(row, problems);
  });

  function resolveRef(
    kind: ReferenceKind,
    name: string,
    problems: RowProblem[],
  ): ImportRefWrite | undefined {
    const ref = refsByKey[kind].get(nameKey(name));
    if (ref !== undefined) {
      if (ref.status === 'active') return { id: ref.id };
      problems.push({ code: 'ROW_REF_ARCHIVED', kind, value: ref.name, column: columnOf(kind) });
      return undefined;
    }
    switch (options.unknownRefs) {
      case 'create':
        return { create: name };
      case 'blank':
        return undefined;
      case 'error':
        problems.push({ code: 'ROW_REF_UNKNOWN', kind, value: name, column: columnOf(kind) });
        return undefined;
    }
  }

  function update(
    row: NormalizedImportRow,
    { id, item, unitCostMinor }: ImportExistingItem,
    problems: RowProblem[],
  ): ClassifiedImportRow {
    const v = row.values;
    const changes: ImportChange[] = [];
    const write: ImportWrite = { refs: {}, custom: {} };
    const precision = item.precision as Precision;

    if (v.unit !== undefined && v.unit.toLowerCase() !== item.unit.toLowerCase()) {
      problems.push({ code: 'ROW_UNIT_CHANGE', column: columnOf('unit'), reason: 'unit' });
    }
    if (v.decimals !== undefined && v.decimals !== item.precision) {
      problems.push({ code: 'ROW_UNIT_CHANGE', column: columnOf('decimals'), reason: 'decimals' });
    }
    const text = (field: 'name' | 'description' | 'orderLink', next: string | undefined) => {
      if (next === undefined || next === item[field]) return;
      changes.push({ field, from: item[field] ?? null, to: next });
      write[field] = next;
    };
    text('name', v.name);
    // A row's SKU always matches first, so a different SKU here is one no item has (matched by
    // name). The same SKU in another case is the same SKU: no change.
    if (v.sku !== undefined && nameKey(v.sku) !== (item.skuLower ?? '')) {
      changes.push({ field: 'sku', from: item.sku ?? null, to: v.sku });
      write.sku = v.sku;
    }
    text('description', v.description);
    text('orderLink', v.orderLink);
    if (v.minQuantity !== undefined) {
      if (!fits(v.minQuantity, precision)) {
        problems.push({
          code: 'ROW_TOO_PRECISE',
          column: columnOf('minQuantity'),
          value: v.minQuantity.text,
          limit: precision,
        });
      } else if (v.minQuantity.value !== item.minQuantity) {
        changes.push({ field: 'minQuantity', from: item.minQuantity, to: v.minQuantity.value });
        write.minQuantity = v.minQuantity.value;
      }
    }
    if (v.unitCostMinor !== undefined && v.unitCostMinor !== unitCostMinor) {
      changes.push({ field: 'unitCost', from: unitCostMinor, to: v.unitCostMinor });
      write.unitCostMinor = v.unitCostMinor;
    }
    for (const kind of REFERENCE_KINDS) {
      const name = v[kind];
      if (name === undefined) continue;
      const ref = resolveRef(kind, name, problems);
      if (ref === undefined) continue;
      const current = item[REF_FIELD[kind]];
      if ('id' in ref && ref.id === current) continue;
      changes.push({
        field: kind,
        from: refName(kind, current),
        to: 'id' in ref ? refName(kind, ref.id) : ref.create,
      });
      write.refs[kind] = ref;
    }
    for (const [fieldId, value] of Object.entries(v.custom)) {
      const stored = item.custom[fieldId];
      const next = value.value;
      const same =
        typeof next === 'object' ? millisOf(stored) === next.date : sameCustomValue(stored, next);
      if (same) continue;
      if (value.archivedOption === true) {
        problems.push({
          code: 'ROW_CUSTOM_INVALID',
          column: columnOf(customTarget(fieldId)),
          value: value.text,
          reason: 'select',
        });
        continue;
      }
      changes.push({
        field: customTarget(fieldId),
        from: shownCustom(fieldId, stored),
        to: shownCustom(fieldId, next),
      });
      write.custom[fieldId] = next;
    }
    if (v.quantity !== undefined) {
      const quantity = v.quantity;
      const column = columnOf('quantity');
      if (!fits(quantity, precision)) {
        problems.push({ code: 'ROW_TOO_PRECISE', column, value: quantity.text, limit: precision });
      } else if (options.quantityMode === 'add') {
        if (quantity.value < 0) problems.push({ code: 'ROW_NEGATIVE', column, reason: 'add' });
        else if (quantity.value !== 0) {
          const to = addQuantities(item.quantity, quantity.value, precision);
          changes.push({
            field: 'quantity',
            mode: 'add',
            from: item.quantity,
            add: quantity.value,
            to,
          });
          write.quantity = { mode: 'add', add: quantity.value };
        }
      } else if (options.quantityMode === 'set') {
        if (quantity.value < 0 && !context.allowNegativeStock) {
          problems.push({ code: 'ROW_NEGATIVE', column, reason: 'stock' });
        } else if (quantity.value !== item.quantity) {
          changes.push({ field: 'quantity', mode: 'set', from: item.quantity, to: quantity.value });
          write.quantity = { mode: 'set', to: quantity.value };
        }
      }
    }

    const base = {
      rowNo: row.rowNo,
      itemId: id,
      baseVersion: item.version,
      baseQuantity: item.quantity,
    };
    if (problems.length > 0) return { ...base, outcome: 'problem', changes: [], problems };
    if (changes.length === 0) return { ...base, outcome: 'unchanged', changes, problems };
    return { ...base, outcome: 'updated', changes, write, problems };
  }

  function create(row: NormalizedImportRow, problems: RowProblem[]): ClassifiedImportRow {
    const v = row.values;
    const changes: ImportChange[] = [];
    const write: ImportWrite = { refs: {}, custom: {} };
    const had = (code: RowProblem['code']) => row.problems.some((p) => p.code === code);

    if (v.name === undefined) {
      // A name too long to read already says so; a missing one is said here.
      const unreadable = row.problems.some((p) => p.column === columnOf('name'));
      if (!unreadable) problems.push({ code: 'ROW_NAME_MISSING' });
    } else {
      write.name = v.name;
      changes.push({ field: 'name', from: null, to: v.name });
    }
    const unit = v.unit === undefined ? undefined : context.units.find((u) => u.label === v.unit);
    if (unit === undefined && !had('ROW_UNIT_UNKNOWN')) problems.push({ code: 'ROW_UNIT_MISSING' });
    const precision = (v.decimals ?? unit?.precision ?? 0) as Precision;
    if (unit !== undefined) {
      write.unit = unit.label;
      write.precision = precision;
      changes.push({ field: 'unit', from: null, to: unit.label });
      if (v.decimals !== undefined) changes.push({ field: 'decimals', from: null, to: v.decimals });
    }
    for (const field of ['sku', 'description', 'orderLink'] as const) {
      const value = v[field];
      if (value === undefined) continue;
      write[field] = value;
      changes.push({ field, from: null, to: value });
    }
    if (v.minQuantity !== undefined) {
      if (!fits(v.minQuantity, precision)) {
        problems.push({
          code: 'ROW_TOO_PRECISE',
          column: columnOf('minQuantity'),
          value: v.minQuantity.text,
          limit: precision,
        });
      } else {
        write.minQuantity = v.minQuantity.value;
        changes.push({ field: 'minQuantity', from: null, to: v.minQuantity.value });
      }
    }
    if (v.unitCostMinor !== undefined) {
      write.unitCostMinor = v.unitCostMinor;
      changes.push({ field: 'unitCost', from: null, to: v.unitCostMinor });
    }
    for (const kind of REFERENCE_KINDS) {
      const name = v[kind];
      if (name === undefined) continue;
      const ref = resolveRef(kind, name, problems);
      if (ref === undefined) continue;
      write.refs[kind] = ref;
      changes.push({
        field: kind,
        from: null,
        to: 'id' in ref ? refName(kind, ref.id) : ref.create,
      });
    }
    for (const [fieldId, value] of Object.entries(v.custom)) {
      if (value.archivedOption === true) {
        problems.push({
          code: 'ROW_CUSTOM_INVALID',
          column: columnOf(customTarget(fieldId)),
          value: value.text,
          reason: 'select',
        });
        continue;
      }
      write.custom[fieldId] = value.value;
      changes.push({
        field: customTarget(fieldId),
        from: null,
        to: shownCustom(fieldId, value.value),
      });
    }
    // Required fields apply to new items (D-074, D-115): active, on all items.
    for (const { id, field } of context.fields) {
      if (field.status !== 'active' || !field.required || field.appliesTo === 'some') continue;
      const column = columnOf(customTarget(id));
      const readProblem = row.problems.some((p) => p.column === column);
      if (v.custom[id] === undefined && !readProblem) {
        problems.push({ code: 'ROW_REQUIRED_FIELD', column: fieldLabel(id) });
      }
    }
    // The starting quantity: blank is 0; `ignore` never reads it (§5.1, §6).
    const start = options.quantityMode === 'ignore' ? undefined : v.quantity;
    if (start !== undefined) {
      const column = columnOf('quantity');
      if (start.value < 0) {
        problems.push({
          code: 'ROW_NEGATIVE',
          column,
          reason: options.quantityMode === 'add' ? 'add' : 'starting',
        });
      } else if (!fits(start, precision)) {
        problems.push({ code: 'ROW_TOO_PRECISE', column, value: start.text, limit: precision });
      }
    }
    const quantity = start?.value ?? 0;
    write.quantity = { mode: 'set', to: quantity };
    changes.push({ field: 'quantity', mode: 'set', from: 0, to: quantity });

    if (problems.length > 0) return { rowNo: row.rowNo, outcome: 'problem', changes: [], problems };
    return { rowNo: row.rowNo, outcome: 'new', changes, write, problems };
  }

  function shownCustom(fieldId: string, value: unknown): ImportDiffValue {
    if (value === undefined || value === null) return null;
    const field = context.fields.find((f) => f.id === fieldId)?.field;
    if (field?.type === 'select' && typeof value === 'string') {
      return field.options?.find((o) => o.id === value)?.label ?? value;
    }
    if (typeof value === 'object') {
      const ms = 'date' in value ? (value as { date: number }).date : millisOf(value);
      return ms === undefined ? null : isoDate(ms);
    }
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? value
      : null;
  }

  // The 500-per-kind cap (D-073): new names in file order; rows naming one past it are Problems.
  const newReferences = Object.fromEntries(
    REFERENCE_KINDS.map((kind) => [kind, [] as string[]]),
  ) as Record<ReferenceKind, string[]>;
  for (const kind of REFERENCE_KINDS) {
    const room = Math.max(0, MAX_REFERENCE_ENTRIES - context.referenceCounts[kind]);
    const accepted = new Map<string, string>();
    for (const row of classified) {
      const ref = row.write?.refs[kind];
      if (ref === undefined || !('create' in ref)) continue;
      const key = nameKey(ref.create);
      if (accepted.has(key)) continue;
      if (accepted.size < room) {
        accepted.set(key, ref.create);
        continue;
      }
      row.problems.push({ code: 'ROW_REF_LIMIT', kind, value: ref.create, column: columnOf(kind) });
    }
    newReferences[kind] = [...accepted.values()];
  }
  for (const row of classified) {
    if (row.outcome !== 'problem' && row.problems.length > 0) {
      row.outcome = 'problem';
      row.changes = [];
      delete row.write;
    }
  }
  // Names only rows that will be imported create.
  for (const kind of REFERENCE_KINDS) {
    const used = new Set(
      classified.flatMap((row) => {
        const ref = row.write?.refs[kind];
        return ref !== undefined && 'create' in ref ? [nameKey(ref.create)] : [];
      }),
    );
    newReferences[kind] = newReferences[kind].filter((name) => used.has(nameKey(name)));
  }

  const count = (outcome: ImportOutcome) =>
    classified.filter((row) => row.outcome === outcome).length;
  return {
    rows: classified,
    summary: {
      new: count('new'),
      updated: count('updated'),
      unchanged: count('unchanged'),
      problem: count('problem'),
      newReferences,
      // Existing items whose stock changes; a new item's starting quantity is said apart.
      quantityChanges: classified.filter(
        (row) =>
          row.outcome === 'updated' &&
          row.write?.quantity !== undefined &&
          row.changes.some((c) => c.field === 'quantity'),
      ).length,
    },
  };
}
