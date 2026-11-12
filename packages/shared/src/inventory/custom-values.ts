import { timestampSchema } from '../schemas/common';
import {
  CUSTOM_TEXT_MAX,
  fieldShowsOn,
  type CustomFieldDoc,
  type CustomFieldType,
  type SelectOption,
} from '../schemas/inventory';

/**
 * Custom values on items (FR-INV-07, D-072, D-074). An item stores `custom[fieldId]`, and a
 * select value is the option ID, so renaming a field or an option never touches items. Archiving
 * keeps every stored value: an archived field's values are hidden, not deleted, and come back
 * when it is restored; an archived option can't be picked for a new value but still shows where
 * it is already used. The item callables (slice 4) and the item screens build on these.
 */

/** A field definition with its document ID. */
export interface FieldWithId {
  id: string;
  field: CustomFieldDoc;
}

export type CustomValueProblem =
  | 'unknown_field'
  | 'archived_field'
  | 'wrong_type'
  | 'too_long'
  | 'unknown_option'
  | 'archived_option'
  | 'required';

const millis = (value: unknown): number | undefined =>
  timestampSchema.safeParse(value).success
    ? (value as { toMillis(): number }).toMillis()
    : undefined;

/** Two stored values are the same value (Timestamps by time). */
export function sameCustomValue(a: unknown, b: unknown): boolean {
  const ta = millis(a);
  return ta !== undefined ? ta === millis(b) : a === b;
}

/** The options a person can pick for a new value: active ones, in their order. */
export function selectableOptions(field: CustomFieldDoc): SelectOption[] {
  return (field.options ?? []).filter((option) => option.status === 'active');
}

function typeProblem(type: CustomFieldType, value: unknown): CustomValueProblem | null {
  switch (type) {
    case 'text':
      if (typeof value !== 'string' || value.trim() === '') return 'wrong_type';
      return value.length > CUSTOM_TEXT_MAX ? 'too_long' : null;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'wrong_type';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'wrong_type';
    case 'date':
      return millis(value) === undefined ? 'wrong_type' : null;
    case 'select':
      return typeof value === 'string' ? null : 'wrong_type';
  }
}

/**
 * Why `value` can't be stored for `field` on an item whose current value is `previous`, or null.
 * A value the item already has is always kept, even for an archived field or option; anything
 * new must fit the type, and a select value must be an active option.
 */
export function customValueProblem(
  field: CustomFieldDoc,
  value: unknown,
  previous: unknown,
): CustomValueProblem | null {
  if (previous !== undefined && sameCustomValue(value, previous)) return null;
  if (field.status === 'archived') return 'archived_field';
  const problem = typeProblem(field.type, value);
  if (problem !== null || field.type !== 'select') return problem;
  const option = field.options?.find((o) => o.id === value);
  if (option === undefined) return 'unknown_option';
  return option.status === 'archived' ? 'archived_option' : null;
}

/**
 * Every problem with an item's custom values, by field ID. `previous` is the stored item's
 * values, or null for a new item, where active required fields must be filled. On an edit, a
 * required field's stored value can't be removed; an item that never had one (the field was made
 * required later) isn't forced to fill it, so its other edits still save.
 */
export function customValuesProblems(
  fields: readonly FieldWithId[],
  previous: Readonly<Record<string, unknown>> | null,
  next: Readonly<Record<string, unknown>>,
): Record<string, CustomValueProblem> {
  const byId = new Map(fields.map((f) => [f.id, f.field]));
  const problems: Record<string, CustomValueProblem> = {};
  for (const [fieldId, value] of Object.entries(next)) {
    const field = byId.get(fieldId);
    const problem =
      field === undefined ? 'unknown_field' : customValueProblem(field, value, previous?.[fieldId]);
    if (problem !== null) problems[fieldId] = problem;
  }
  for (const { id, field } of fields) {
    if (field.status !== 'active' || !field.required || next[id] !== undefined) continue;
    if (previous === null || previous[id] !== undefined) problems[id] = 'required';
  }
  return problems;
}

/**
 * The values to store after an edit: `edits` for active fields, plus every stored value of an
 * archived field, which an edit can't see or clear (D-072). Restoring the field shows them again.
 */
export function keepArchivedValues(
  fields: readonly FieldWithId[],
  previous: Readonly<Record<string, unknown>>,
  edits: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const archived = new Set(fields.filter((f) => f.field.status === 'archived').map((f) => f.id));
  const kept = Object.fromEntries(Object.entries(previous).filter(([id]) => archived.has(id)));
  const editable = Object.fromEntries(Object.entries(edits).filter(([id]) => !archived.has(id)));
  return { ...editable, ...kept };
}

/** One custom value as an item screen shows it. */
export interface ShownCustomValue {
  fieldId: string;
  label: string;
  type: CustomFieldType;
  value: unknown;
  /** Select values: the option's current label, and whether the option is archived. */
  option?: { label: string; archived: boolean };
}

const byOrder = (a: FieldWithId, b: FieldWithId) =>
  a.field.order - b.field.order || a.field.label.localeCompare(b.field.label);

/**
 * The values an item shows, in field order (D-115): active fields only (an archived field's values
 * are kept but hidden until it is restored), each on every item if it applies to all (`value`
 * undefined when the item has none: shown as "—"), or only where the item holds a value. A select
 * value shows its option's current label, also when the option is archived; an ID that matches no
 * option is not shown.
 */
export function shownCustomValues(
  fields: readonly FieldWithId[],
  custom: Readonly<Record<string, unknown>>,
): ShownCustomValue[] {
  return [...fields]
    .filter(({ id, field }) => field.status === 'active' && fieldShowsOn(field, custom[id]))
    .sort(byOrder)
    .flatMap(({ id, field }): ShownCustomValue[] => {
      const value = custom[id];
      const shown = { fieldId: id, label: field.label, type: field.type, value };
      if (field.type !== 'select' || value === undefined) return [shown];
      const option = field.options?.find((o) => o.id === value);
      if (option === undefined) return [];
      return [
        { ...shown, option: { label: option.label, archived: option.status === 'archived' } },
      ];
    });
}

/**
 * The fields an item's form shows, in order (D-115): active fields that apply to all, plus those
 * named in `present` (the item's stored values, and any a manager added in this form). A field
 * stays while its value is cleared, so it doesn't vanish mid-edit.
 */
export function formFields(
  fields: readonly FieldWithId[],
  present: ReadonlySet<string>,
): FieldWithId[] {
  return [...fields]
    .filter(
      ({ id, field }) =>
        field.status === 'active' && (field.appliesTo !== 'some' || present.has(id)),
    )
    .sort(byOrder);
}

/** The fields "Use an existing field" offers (D-115): active, `some`, not already on the form. */
export function addableFields(
  fields: readonly FieldWithId[],
  shown: readonly FieldWithId[],
): FieldWithId[] {
  const on = new Set(shown.map((f) => f.id));
  return [...fields]
    .filter(
      ({ id, field }) => field.status === 'active' && field.appliesTo === 'some' && !on.has(id),
    )
    .sort(byOrder);
}
