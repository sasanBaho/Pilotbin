import { fieldShowsOn } from '@pilotbin/shared';

/**
 * cloud-check-items' line for a field only some items have (D-115), as a pure verdict over what
 * the check read back. Labels come from scripts/lib/check-detail.mjs only.
 */
export type SomeFieldVerdict =
  | true
  | { label: 'no-item-id' | 'field-not-shown' | 'field-shown' | 'writes-allowed' }
  | { httpStatus: number }
  | { response: number };

interface Called {
  status: number;
  code: string | undefined;
}

/**
 * `calls`: creating the "some" field, then the two items (with and without its value); all must
 * succeed. `reads`: the employee's reads of those two items, each the HTTP status and the item's
 * `custom` map. The item with the value must show the field with exactly `value`; the other must
 * not show it (the app's own `fieldShowsOn`). `refusals`: required plus "some" on create and on
 * update, each INVALID_INPUT; `fieldsBefore`/`fieldsAfter` and `storedAfter` prove neither wrote.
 */
export function someFieldVerdict(input: {
  calls: readonly Called[];
  fieldId: string | undefined;
  value: string;
  reads: readonly { status: number; custom: Record<string, unknown> | undefined }[];
  refusals: readonly Called[];
  fieldsBefore: number;
  fieldsAfter: number;
  storedAfter: { required?: unknown; appliesTo?: unknown } | undefined;
}): SomeFieldVerdict {
  const failed = input.calls.findIndex((c) => c.status !== 200);
  if (failed !== -1) return { response: failed };
  const fieldId = input.fieldId;
  if (fieldId === undefined) return { label: 'no-item-id' };
  const unread = input.reads.find((r) => r.status !== 200);
  if (unread !== undefined) return { httpStatus: unread.status };
  const [withValue, without] = input.reads;
  const field = { appliesTo: 'some' as const };
  if (withValue === undefined || without === undefined) return { label: 'field-not-shown' };
  const held = withValue.custom?.[fieldId];
  if (!fieldShowsOn(field, held) || held !== input.value) return { label: 'field-not-shown' };
  if (fieldShowsOn(field, without.custom?.[fieldId])) return { label: 'field-shown' };
  for (const [i, refusal] of input.refusals.entries()) {
    if (refusal.status === 200) return { label: 'writes-allowed' };
    if (refusal.code !== 'INVALID_INPUT') return { response: input.calls.length + i };
  }
  if (
    input.fieldsAfter !== input.fieldsBefore ||
    input.storedAfter?.required !== false ||
    input.storedAfter.appliesTo !== 'some'
  ) {
    return { label: 'writes-allowed' };
  }
  return true;
}
