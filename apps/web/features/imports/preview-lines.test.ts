import type { FieldWithId } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { rowFixture } from './import-fixtures.testkit';
import { changeLine, rowLabel, targetLabel } from './preview-lines';

const FIELD_ID = 'FieldFieldFieldField';
const fields = [{ id: FIELD_ID, field: { label: 'Finish' } }] as unknown as FieldWithId[];
const ctx = { fields, currency: 'USD' as const };

describe('targetLabel', () => {
  it('names fields as the Columns step does, custom fields by label', () => {
    expect(targetLabel('minQuantity', fields)).toBe('Minimum');
    expect(targetLabel(`custom:${FIELD_ID}`, fields)).toBe('Finish');
    expect(targetLabel('custom:GoneGoneGoneGoneGone', fields)).toBe('A custom field');
  });
});

describe('changeLine: one line of a row’s diff (D-159 §5.5)', () => {
  it('quantities, in each mode', () => {
    expect(changeLine({ field: 'quantity', mode: 'set', from: 12, to: 20 }, ctx, false)).toBe(
      'Quantity 12 → 20',
    );
    expect(
      changeLine({ field: 'quantity', mode: 'add', from: 12, add: 8, to: 20 }, ctx, false),
    ).toBe('Quantity 12 + 8 = 20');
    expect(changeLine({ field: 'quantity', mode: 'set', from: 0, to: 2.5 }, ctx, true)).toBe(
      'Quantity: 2.5',
    );
  });

  it('an update shows from → to, with “(empty)” for nothing', () => {
    expect(changeLine({ field: 'supplier', from: null, to: 'Acme' }, ctx, false)).toBe(
      'Supplier (empty) → Acme',
    );
    expect(changeLine({ field: 'sku', from: 'A-1', to: '' }, ctx, false)).toBe('SKU A-1 → (empty)');
  });

  it('a new item lists its values', () => {
    expect(changeLine({ field: 'name', from: null, to: 'Primer' }, ctx, true)).toBe('Name: Primer');
    expect(changeLine({ field: `custom:${FIELD_ID}`, from: null, to: 'Matt' }, ctx, true)).toBe(
      'Finish: Matt',
    );
  });

  it('a unit cost in the company’s currency, from minor units', () => {
    expect(changeLine({ field: 'unitCost', from: 1200, to: 1250 }, ctx, false)).toBe(
      'Unit cost $12.00 → $12.50',
    );
  });

  it('yes and no, and long text cut at 60 characters', () => {
    expect(changeLine({ field: `custom:${FIELD_ID}`, from: false, to: true }, ctx, false)).toBe(
      'Finish No → Yes',
    );
    const long = 'x'.repeat(80);
    const line = changeLine({ field: 'description', from: null, to: long }, ctx, true);
    expect(line).toBe(`Description: ${'x'.repeat(59)}…`);
  });
});

describe('rowLabel', () => {
  const row = rowFixture();
  it('the row number and the Name cell', () => {
    expect(rowLabel(row, { name: 0, sku: 1 })).toBe('Row 2 · Primer 1 L');
  });
  it('the SKU when Name isn’t mapped', () => {
    expect(rowLabel(row, { sku: 1 })).toBe('Row 2 · PR-1');
  });
  it('the row number alone when neither has a value', () => {
    expect(rowLabel(rowFixture({ cells: [] }), { name: 0 })).toBe('Row 2');
  });
});
