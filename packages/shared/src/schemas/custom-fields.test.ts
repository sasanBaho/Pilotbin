import { describe, expect, it } from 'vitest';

import {
  createCustomFieldInputSchema,
  customFieldTargetSchema,
  optionListSchema,
  REQUIRED_NEEDS_ALL,
  updateCustomFieldInputSchema,
} from './custom-fields';
import { customFieldDocSchema } from './inventory';
import { validDocs } from './test-fixtures';

const companyId = '0123456789abcdef0123456789abcdef';
const requestId = '00000000-0000-4000-8000-000000000001';
const id = 'fieldAAAAAAAAAAAAAA1';
const option = (optionId: string, label: string, status = 'active') => ({
  id: optionId,
  label,
  status,
});
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;
const create = (field: Record<string, unknown>) =>
  ok(createCustomFieldInputSchema, { companyId, requestId, field });
const update = (changes: Record<string, unknown>) =>
  ok(updateCustomFieldInputSchema, { companyId, id, expectedVersion: 1, changes });

describe('select options', () => {
  it('two options with the same label ignoring case and spacing are refused (D-072)', () => {
    const duplicates = [option('optAAAAA', 'Matte'), option('optBBBBB', '  MATTE ')];
    expect(ok(optionListSchema, duplicates)).toBe(false);
    expect(optionListSchema.safeParse(duplicates).error?.issues[0]?.message).toBe(
      'Two options have the same name.',
    );
    // Also when one of them is archived: an archived option keeps its label.
    expect(
      ok(optionListSchema, [option('optAAAAA', 'Matte'), option('optBBBBB', 'matte', 'archived')]),
    ).toBe(false);
    expect(create({ label: 'Finish', type: 'select', required: false, options: duplicates })).toBe(
      false,
    );
    expect(update({ options: duplicates })).toBe(false);
  });

  it('IDs are 8 letters or digits and unique; 1–100 options', () => {
    expect(ok(optionListSchema, [option('optAAAAA', 'A'), option('optAAAAA', 'B')])).toBe(false);
    expect(ok(optionListSchema, [option('opt-AAAA', 'A')])).toBe(false);
    expect(ok(optionListSchema, [])).toBe(false);
    const many = Array.from({ length: 101 }, (_, i) =>
      option(`o${String(i).padStart(7, '0')}`, `Option ${String(i)}`),
    );
    expect(ok(optionListSchema, many)).toBe(false);
    expect(ok(optionListSchema, many.slice(0, 100))).toBe(true);
  });
});

describe('createCustomField input', () => {
  it('options exist exactly for select fields, and start active', () => {
    expect(create({ label: 'Colour', type: 'text', required: false })).toBe(true);
    expect(
      create({
        label: 'Colour',
        type: 'text',
        required: false,
        options: [option('optAAAAA', 'A')],
      }),
    ).toBe(false);
    expect(create({ label: 'Finish', type: 'select', required: true })).toBe(false);
    expect(
      create({
        label: 'Finish',
        type: 'select',
        required: false,
        options: [option('optAAAAA', 'Matte', 'archived')],
      }),
    ).toBe(false);
    expect(create({ label: 'Size', type: 'colour', required: false })).toBe(false);
  });

  it('server-owned fields are refused', () => {
    for (const extra of [{ status: 'archived' }, { order: 3 }, { createdBy: 'x' }]) {
      expect(create({ label: 'Colour', type: 'text', required: false, ...extra })).toBe(false);
    }
  });
});

describe('updateCustomField input', () => {
  it('the type cannot be changed (D-072): there is no such field', () => {
    expect(update({ type: 'number' })).toBe(false);
    expect(update({ label: 'Colour', type: 'text' })).toBe(false);
  });

  it('label, required and options; something must change', () => {
    expect(update({ label: 'Color' })).toBe(true);
    expect(update({ required: true })).toBe(true);
    expect(update({ options: [option('optAAAAA', 'Matte', 'archived')] })).toBe(true);
    expect(update({})).toBe(false);
    expect(update({ status: 'archived' })).toBe(false);
  });
});

describe('archive and restore input', () => {
  it('an ID and nothing else', () => {
    expect(ok(customFieldTargetSchema, { companyId, id })).toBe(true);
    expect(ok(customFieldTargetSchema, { companyId, id, status: 'active' })).toBe(false);
  });
});

describe('where a field shows (D-115)', () => {
  const stored = validDocs['companies/{cid}/customFields/{fieldId}'];
  const text = { label: 'Colour', type: 'text', required: false };
  const message = (value: unknown) => {
    const result = createCustomFieldInputSchema.safeParse({ companyId, requestId, field: value });
    return result.success ? undefined : result.error.issues[0]?.message;
  };

  it('optional, "all" or "some"; absent is accepted (fields made before D-115)', () => {
    expect(ok(customFieldDocSchema, stored)).toBe(true);
    expect(ok(customFieldDocSchema, { ...stored, appliesTo: 'all' })).toBe(true);
    expect(ok(customFieldDocSchema, { ...stored, appliesTo: 'some' })).toBe(true);
    expect(ok(customFieldDocSchema, { ...stored, appliesTo: 'many' })).toBe(false);
    expect(create(text)).toBe(true);
    expect(create({ ...text, appliesTo: 'all' })).toBe(true);
    expect(create({ ...text, appliesTo: 'some' })).toBe(true);
    expect(create({ ...text, appliesTo: 'many' })).toBe(false);
    expect(update({ appliesTo: 'some' })).toBe(true);
  });

  it('required only with "all": refused with "some" on create, on update and when stored', () => {
    expect(message({ ...text, required: true, appliesTo: 'some' })).toBe(REQUIRED_NEEDS_ALL);
    expect(create({ ...text, required: true, appliesTo: 'all' })).toBe(true);
    expect(create({ ...text, required: true })).toBe(true);
    expect(update({ required: true, appliesTo: 'some' })).toBe(false);
    expect(ok(customFieldDocSchema, { ...stored, required: true, appliesTo: 'some' })).toBe(false);
  });
});
