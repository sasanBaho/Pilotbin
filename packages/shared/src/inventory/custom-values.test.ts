import { describe, expect, it } from 'vitest';

import { fieldShowsOn, type CustomFieldDoc } from '../schemas/inventory';
import {
  addableFields,
  customValueProblem,
  customValuesProblems,
  formFields,
  keepArchivedValues,
  selectableOptions,
  shownCustomValues,
  type FieldWithId,
} from './custom-values';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const FINISH = 'finishAAAAAAAAAAAAA1';
const COLOUR = 'colourAAAAAAAAAAAAA1';
const WIDTH = 'widthAAAAAAAAAAAAAA1';
const SINCE = 'sinceAAAAAAAAAAAAAA1';

/** The values an item holds, as shown (empty "all" fields show as "—" too, D-115). */
const held = (fields: Parameters<typeof shownCustomValues>[0], custom: Record<string, unknown>) =>
  shownCustomValues(fields, custom).filter((v) => v.value !== undefined);

function field(overrides: Partial<CustomFieldDoc>): CustomFieldDoc {
  return {
    label: 'Field',
    type: 'text',
    required: false,
    order: 0,
    status: 'active',
    createdAt: ts(0),
    createdBy: 'aliceUid01',
    updatedAt: ts(0),
    version: 1,
    ...overrides,
  };
}

const finish = (overrides: Partial<CustomFieldDoc> = {}) =>
  field({
    label: 'Finish',
    type: 'select',
    order: 0,
    options: [
      { id: 'optMatte', label: 'Matte', status: 'active' },
      { id: 'optGloss', label: 'Gloss', status: 'archived' },
    ],
    ...overrides,
  });
const fields = (overrides: Record<string, Partial<CustomFieldDoc>> = {}): FieldWithId[] => [
  { id: FINISH, field: finish(overrides[FINISH]) },
  { id: COLOUR, field: field({ label: 'Colour', order: 1, ...overrides[COLOUR] }) },
  { id: WIDTH, field: field({ label: 'Width', type: 'number', order: 2, ...overrides[WIDTH] }) },
  { id: SINCE, field: field({ label: 'Since', type: 'date', order: 3, ...overrides[SINCE] }) },
];
/** An item's stored values. */
const ITEM = { [FINISH]: 'optMatte', [COLOUR]: 'Teal', [WIDTH]: 12.5 };

describe('renaming a field or an option keeps item values attached (D-072)', () => {
  it('values are keyed by field ID and hold the option ID, so a rename only changes labels', () => {
    const before = held(fields(), ITEM);
    const renamed = fields({
      [FINISH]: {
        label: 'Surface',
        options: [
          { id: 'optMatte', label: 'Flat', status: 'active' },
          { id: 'optGloss', label: 'Gloss', status: 'archived' },
        ],
      },
      [COLOUR]: { label: 'Color' },
    });
    const after = held(renamed, ITEM);
    expect(before.map((v) => [v.label, v.option?.label ?? v.value])).toEqual([
      ['Finish', 'Matte'],
      ['Colour', 'Teal'],
      ['Width', 12.5],
    ]);
    expect(after.map((v) => [v.label, v.option?.label ?? v.value])).toEqual([
      ['Surface', 'Flat'],
      ['Color', 'Teal'],
      ['Width', 12.5],
    ]);
    // And the stored values, unchanged, are still valid for the renamed fields.
    expect(customValuesProblems(renamed, ITEM, ITEM)).toEqual({});
  });
});

describe('an archived option (D-072)', () => {
  it('is not offered for new values', () => {
    expect(selectableOptions(finish()).map((o) => o.label)).toEqual(['Matte']);
  });

  it('is refused as a new value, but an item that already has it keeps it', () => {
    expect(customValueProblem(finish(), 'optGloss', undefined)).toBe('archived_option');
    expect(customValueProblem(finish(), 'optGloss', 'optMatte')).toBe('archived_option');
    expect(customValueProblem(finish(), 'optGloss', 'optGloss')).toBeNull();
  });

  it('still shows on an item that has it, marked archived, with its current label', () => {
    expect(held(fields(), { [FINISH]: 'optGloss' })).toEqual([
      {
        fieldId: FINISH,
        label: 'Finish',
        type: 'select',
        value: 'optGloss',
        option: { label: 'Gloss', archived: true },
      },
    ]);
  });

  it('an option ID that matches nothing is refused and not shown', () => {
    expect(customValueProblem(finish(), 'optNope1', undefined)).toBe('unknown_option');
    expect(held(fields(), { [FINISH]: 'optNope1' })).toEqual([]);
  });
});

describe('archiving a field and restoring it brings its values back (D-072)', () => {
  const archived = fields({ [COLOUR]: { status: 'archived' } });

  it('while archived: the value is hidden, but an edit keeps it stored', () => {
    expect(held(archived, ITEM).map((v) => v.label)).toEqual(['Finish', 'Width']);
    // An edit form only sees active fields; what it sends can't drop or change the hidden value.
    const edits = { [FINISH]: 'optMatte', [WIDTH]: 14, [COLOUR]: 'Overwritten' };
    expect(keepArchivedValues(archived, ITEM, edits)).toEqual({
      [FINISH]: 'optMatte',
      [WIDTH]: 14,
      [COLOUR]: 'Teal',
    });
    expect(keepArchivedValues(archived, ITEM, { [WIDTH]: 14 })).toEqual({
      [WIDTH]: 14,
      [COLOUR]: 'Teal',
    });
  });

  it('a new value for an archived field is refused; the kept one is fine', () => {
    expect(customValueProblem(archived[1]?.field as CustomFieldDoc, 'Red', 'Teal')).toBe(
      'archived_field',
    );
    expect(customValueProblem(archived[1]?.field as CustomFieldDoc, 'Teal', 'Teal')).toBeNull();
  });

  it('after restoring, the same stored value shows again', () => {
    const restored = fields({ [COLOUR]: { status: 'active' } });
    expect(shownCustomValues(restored, ITEM).find((v) => v.fieldId === COLOUR)?.value).toBe('Teal');
  });
});

describe('types and required fields', () => {
  it('each type takes its own kind of value', () => {
    const [, colour, width, since] = fields().map((f) => f.field);
    expect(customValueProblem(colour as CustomFieldDoc, 'Teal', undefined)).toBeNull();
    expect(customValueProblem(colour as CustomFieldDoc, '   ', undefined)).toBe('wrong_type');
    expect(customValueProblem(colour as CustomFieldDoc, 'x'.repeat(501), undefined)).toBe(
      'too_long',
    );
    expect(customValueProblem(width as CustomFieldDoc, '12', undefined)).toBe('wrong_type');
    expect(customValueProblem(width as CustomFieldDoc, Number.NaN, undefined)).toBe('wrong_type');
    expect(customValueProblem(since as CustomFieldDoc, ts(5), undefined)).toBeNull();
    expect(customValueProblem(since as CustomFieldDoc, '2026-10-22', undefined)).toBe('wrong_type');
    expect(customValueProblem(field({ type: 'boolean' }), 'yes', undefined)).toBe('wrong_type');
    // A Timestamp equal in time to the stored one is unchanged.
    expect(
      customValueProblem(field({ type: 'date', status: 'archived' }), ts(5), ts(5)),
    ).toBeNull();
  });

  it('a new item must fill active required fields; unknown fields are refused', () => {
    const required = fields({
      [WIDTH]: { required: true },
      [SINCE]: { required: true, status: 'archived' },
    });
    expect(customValuesProblems(required, null, { [COLOUR]: 'Teal' })).toEqual({
      [WIDTH]: 'required',
    });
    // An existing item isn't forced to fill a field made required later.
    expect(customValuesProblems(required, {}, { [COLOUR]: 'Teal' })).toEqual({});
    expect(
      customValuesProblems(required, null, { [WIDTH]: 3, ['nope'.padEnd(20, 'A')]: 1 }),
    ).toEqual({ ['nope'.padEnd(20, 'A')]: 'unknown_field' });
  });

  it('an edit can’t remove a required value, but an item that never had one still saves', () => {
    const required = fields({
      [WIDTH]: { required: true },
      [SINCE]: { required: true, status: 'archived' },
    });
    // Had a width, the edit drops it: refused.
    expect(customValuesProblems(required, { [WIDTH]: 3 }, { [COLOUR]: 'Teal' })).toEqual({
      [WIDTH]: 'required',
    });
    // Had a width, the edit changes it: fine.
    expect(customValuesProblems(required, { [WIDTH]: 3 }, { [WIDTH]: 4 })).toEqual({});
    // Never had one (made required later), the edit changes something else: fine.
    expect(customValuesProblems(required, { [COLOUR]: 'Red' }, { [COLOUR]: 'Teal' })).toEqual({});
    // An archived required field is never enforced, even when its value goes.
    expect(customValuesProblems(required, { [WIDTH]: 3, [SINCE]: ts(5) }, { [WIDTH]: 3 })).toEqual(
      {},
    );
    // A field that isn't required can be cleared.
    expect(customValuesProblems(fields({}), { [WIDTH]: 3 }, {})).toEqual({});
  });
});

describe('where a field shows (D-115)', () => {
  const all = { id: 'fieldAllAAAAAAAAAAA1', field: field({ label: 'Colour', order: 0 }) };
  const legacy = { id: 'fieldOldAAAAAAAAAAA1', field: field({ label: 'Batch', order: 1 }) };
  const some = {
    id: 'fieldSomeAAAAAAAAAA1',
    field: field({ label: 'Voltage', order: 2, appliesTo: 'some' }),
  };
  const archivedSome = {
    id: 'fieldArchAAAAAAAAAA1',
    field: field({ label: 'Old', order: 3, appliesTo: 'some', status: 'archived' }),
  };
  const list = [some, all, legacy, archivedSome];

  it('an "all" field (or one with no appliesTo) shows on every item; empty, its value is undefined ("—")', () => {
    expect(fieldShowsOn({}, undefined)).toBe(true);
    expect(fieldShowsOn({ appliesTo: 'all' }, undefined)).toBe(true);
    expect(shownCustomValues(list, {}).map((v) => [v.label, v.value])).toEqual([
      ['Colour', undefined],
      ['Batch', undefined],
    ]);
  });

  it('a "some" field shows only where the item holds a value', () => {
    expect(fieldShowsOn({ appliesTo: 'some' }, undefined)).toBe(false);
    expect(fieldShowsOn({ appliesTo: 'some' }, '12 V')).toBe(true);
    expect(shownCustomValues(list, { [some.id]: '12 V' }).map((v) => v.label)).toEqual([
      'Colour',
      'Batch',
      'Voltage',
    ]);
  });

  it('the form: "all" fields, plus "some" fields the item has or the manager added; never archived ones', () => {
    expect(formFields(list, new Set()).map((f) => f.id)).toEqual([all.id, legacy.id]);
    expect(formFields(list, new Set([some.id, archivedSome.id])).map((f) => f.id)).toEqual([
      all.id,
      legacy.id,
      some.id,
    ]);
  });

  it('"Use an existing field": active "some" fields not already on the form', () => {
    expect(addableFields(list, formFields(list, new Set())).map((f) => f.id)).toEqual([some.id]);
    expect(addableFields(list, formFields(list, new Set([some.id])))).toEqual([]);
  });
});
