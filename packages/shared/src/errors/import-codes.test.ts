import { describe, expect, it } from 'vitest';

import { ROW_PROBLEM_CODES, rowProblemText, type RowProblem } from '../import/problems';
import { importCaps, importRefusalMessage, IMPORT_REFUSAL_CODES } from './import-codes';

describe('import words (§2, §13)', () => {
  const reasons: Array<NonNullable<RowProblem['reason']> | undefined> = [
    undefined,
    'add',
    'stock',
    'starting',
    'minimum',
    'decimals',
    'select',
    'date',
    'yesNo',
    'too_large',
    'spaces',
  ];
  const problems: RowProblem[] = ROW_PROBLEM_CODES.flatMap((code) =>
    reasons.map((reason): RowProblem => ({
      code,
      column: 'Qty',
      value: '9',
      limit: 2,
      rows: [4, 9],
      count: 2,
      kind: 'supplier' as const,
      ...(reason === undefined ? {} : { reason }),
    })),
  );

  it('every refusal and every row problem has plain words, never "conflict" or "error"', () => {
    for (const code of IMPORT_REFUSAL_CODES) {
      const text = importRefusalMessage(code);
      expect(text.length, code).toBeGreaterThan(10);
      expect(text, code).not.toMatch(/conflict|error/i);
    }
    for (const problem of problems) {
      const text = rowProblemText(problem);
      expect(text.length, problem.code).toBeGreaterThan(5);
      expect(text, problem.code).not.toMatch(/conflict|error/i);
      expect(text, problem.code).not.toContain('undefined');
    }
  });

  it('the note’s sentences, as written', () => {
    expect(importRefusalMessage('IMPORT_MAPPING_INVALID')).toBe(
      'Choose a column for Name and Unit to add new items.',
    );
    expect(importRefusalMessage('IMPORT_FILE_TOO_LARGE')).toBe('Files can be up to 5 MB.');
    expect(importRefusalMessage('IMPORT_TOO_MANY_ROWS')).toBe(
      'This sheet has more than 5,000 rows. Split it and import each part.',
    );
    // D-159: what is duplicated, and that none of the copies is imported.
    expect(
      rowProblemText({ code: 'ROW_DUPLICATE_IN_FILE', reason: 'sku', value: 'GL-1', rows: [6] }),
    ).toBe('Same SKU (GL-1) as row 6. Neither row will be imported.');
    expect(
      rowProblemText({
        code: 'ROW_DUPLICATE_IN_FILE',
        reason: 'name',
        value: 'Gloves',
        rows: [4, 9],
      }),
    ).toBe('Same name (Gloves) as rows 4 and 9. None of these rows will be imported.');
    // Over the 20 row numbers kept, the count says the rest.
    expect(
      rowProblemText({
        code: 'ROW_DUPLICATE_IN_FILE',
        reason: 'sku',
        value: 'X',
        rows: [2, 3],
        count: 5,
      }),
    ).toBe('Same SKU (X) as rows 2, 3 and 3 more. None of these rows will be imported.');
    // A preview stored before D-159 has neither the key nor the value.
    expect(rowProblemText({ code: 'ROW_DUPLICATE_IN_FILE', rows: [4, 9] })).toBe(
      'Also in rows 4 and 9. None of these rows will be imported.',
    );
    expect(rowProblemText({ code: 'ROW_AMBIGUOUS_NAME', value: 'Gloves', count: 2 })).toBe(
      '2 items are called “Gloves”; add a SKU to choose.',
    );
    expect(rowProblemText({ code: 'ROW_ITEM_ARCHIVED' })).toBe('Archived; restore it first.');
    expect(rowProblemText({ code: 'ROW_UNIT_CHANGE', column: 'UOM', reason: 'unit' })).toBe(
      'UOM: units can’t change in an import.',
    );
    expect(rowProblemText({ code: 'ROW_NEGATIVE', column: 'Qty', reason: 'add' })).toBe(
      'Qty: Add only takes 0 or more; use Replace to lower stock.',
    );
    expect(rowProblemText({ code: 'ROW_COST_INVALID', column: 'Price' })).toContain(
      'Price must be an amount like 12.50',
    );
    expect(rowProblemText({ code: 'ROW_REF_ARCHIVED', kind: 'supplier', value: 'Acme' })).toBe(
      'Supplier “Acme” is archived.',
    );
    expect(rowProblemText({ code: 'ROW_CHANGED' })).toBe(
      'Changed meanwhile: someone updated this item after the preview.',
    );
  });

  it('a plan can only lower the caps (§17 Q1)', () => {
    expect(importCaps({ maxImportFileMb: 10, maxImportRows: 20_000 })).toEqual({
      fileMb: 5,
      rows: 5000,
    });
    expect(importCaps({ maxImportFileMb: 2, maxImportRows: 1000 })).toEqual({
      fileMb: 2,
      rows: 1000,
    });
    expect(importCaps({})).toEqual({ fileMb: 5, rows: 5000 });
    expect(importCaps({ maxImportFileMb: -1, maxImportRows: Number.NaN })).toEqual({
      fileMb: 5,
      rows: 5000,
    });
    expect(importRefusalMessage('IMPORT_TOO_MANY_ROWS', { rows: 1000 })).toContain('1,000 rows');
  });
});
