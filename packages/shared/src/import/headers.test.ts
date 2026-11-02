import { describe, expect, it } from 'vitest';

import { IMPORT_SYNONYMS } from './headers';
import {
  columnLetter,
  columnNames,
  detectHeaderRow,
  headerSignature,
  normalizeHeader,
  suggestMapping,
} from './headers';
import { FIELD_IDS, FIELDS, SHEET } from './import-fixtures';

describe('header detection (§3, §14)', () => {
  it('finds the header row under a title row', () => {
    expect(detectHeaderRow(SHEET, FIELDS)).toBe(1);
  });

  it('a data row never beats the headers; nothing qualifies → 0', () => {
    expect(
      detectHeaderRow([
        ['Name', 'Qty'],
        ['Glue', 4],
      ]),
    ).toBe(0);
    expect(detectHeaderRow([[null], ['only one']])).toBe(0);
  });

  it('looks only at the first 20 rows', () => {
    const rows = [...Array.from({ length: 20 }, () => ['note', 'x']), ['Name', 'Qty', 'Unit']];
    expect(detectHeaderRow(rows)).toBe(0);
  });
});

describe('the synonym table and suggestMapping (§5.2)', () => {
  it('headers are normalized: NFKC, lower case, punctuation and spaces gone', () => {
    expect(normalizeHeader(' Qty. On-Hand ')).toBe('qtyonhand');
    expect(normalizeHeader('Ｕｎｉｔ ｃｏｓｔ ($)')).toBe('unitcost');
  });

  it('the note’s synonyms map as written (D-136: price and cost to Unit cost)', () => {
    for (const word of ['qty', 'quantity', 'onhand', 'stock', 'count']) {
      expect(IMPORT_SYNONYMS.quantity).toContain(word);
    }
    for (const word of ['min', 'reorderpoint', 'reorderlevel']) {
      expect(IMPORT_SYNONYMS.minQuantity).toContain(word);
    }
    for (const word of ['cost', 'unitcost', 'price'])
      expect(IMPORT_SYNONYMS.unitCost).toContain(word);
  });

  it('suggests from the headers; custom fields by label; first column wins a target', () => {
    const headers = SHEET[1] ?? [];
    const { mapping, suggested, templateId } = suggestMapping({ headers, fields: FIELDS });
    expect(mapping).toEqual({
      name: 0,
      sku: 1,
      quantity: 2,
      unit: 3,
      unitCost: 4,
      supplier: 5,
      [`custom:${FIELD_IDS.colour}`]: 6,
    });
    expect(suggested).toHaveLength(7);
    expect(templateId).toBeUndefined();
    expect(suggestMapping({ headers: ['Qty', 'Stock'] }).mapping).toEqual({ quantity: 0 });
  });

  it('"description" is Name when nothing else is', () => {
    expect(suggestMapping({ headers: ['Description', 'Qty'] }).mapping).toEqual({
      name: 0,
      quantity: 1,
    });
    expect(suggestMapping({ headers: ['Product', 'Description'] }).mapping).toEqual({
      name: 0,
      description: 1,
    });
  });

  it('archived custom fields are never suggested', () => {
    expect(suggestMapping({ headers: ['Retired'], fields: FIELDS }).mapping).toEqual({});
  });

  it('a saved template with the same signature wins, without stale columns or fields', () => {
    const headers = ['Thing', 'How many', 'Colour'];
    const result = suggestMapping({
      headers,
      fields: FIELDS,
      templates: [
        {
          id: 'tpl1',
          headerSignature: headerSignature(headers),
          mapping: {
            name: 0,
            quantity: 1,
            [`custom:${FIELD_IDS.retired}`]: 2,
            unit: 7,
          },
        },
      ],
    });
    expect(result).toEqual({
      mapping: { name: 0, quantity: 1 },
      suggested: ['name', 'quantity'],
      templateId: 'tpl1',
    });
  });
});

describe('template signatures and column names', () => {
  it('the same headers (as normalized) give the same signature; order matters', () => {
    expect(headerSignature(['Name', 'Qty'])).toBe(headerSignature([' name', 'QTY.']));
    expect(headerSignature(['Name', 'Qty'])).not.toBe(headerSignature(['Qty', 'Name']));
    expect(headerSignature(['Name'])).toMatch(/^h1-[0-9a-f]{16}$/);
  });

  it('a blank header is "Column C"; a repeated one says which column', () => {
    expect(columnNames(['Qty', null, 'qty', 'Name'])).toEqual([
      'Qty (column A)',
      'Column B',
      'qty (column C)',
      'Name',
    ]);
    expect([0, 25, 26, 51, 52].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA']);
  });
});
