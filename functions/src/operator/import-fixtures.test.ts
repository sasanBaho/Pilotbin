import { describe, expect, it } from 'vitest';

import { ImportReadError, importReadCaps, inspectImportFile } from '../features/imports/reader';
import { CHECK_SHEET_NAME, checkWorkbook, checkZipBomb } from './import-fixtures';

/** cloud-check-imports' files, read by the real reader (D-143). */
const caps = importReadCaps({});

describe('the import check files', () => {
  it('the workbook lists its one sheet, with the header row detected', async () => {
    const overview = await inspectImportFile(checkWorkbook(), { kind: 'xlsx', caps });
    expect(overview.sheets.map((s) => [s.name, s.rows, s.columns, s.headerRow])).toEqual([
      [CHECK_SHEET_NAME, 3, 4, 0],
    ]);
    expect(overview.sheets[0]?.preview?.[1]).toEqual(['Black ink', 'INK-BK', '12', 'box']);
  });

  it('the bomb is small enough to upload and refused as unsafe by its ratio', async () => {
    const bomb = checkZipBomb();
    expect(bomb.length).toBeLessThan(100 * 1024);
    const refused = await inspectImportFile(bomb, { kind: 'xlsx', caps }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ImportReadError);
    expect(refused).toMatchObject({ code: 'IMPORT_FILE_UNSAFE', reason: 'zip_ratio' });
  });
});
