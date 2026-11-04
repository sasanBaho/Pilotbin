import { importRefusalMessage } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { checkChosenFile } from './chosen-file';

const file = (name: string, size: number) => ({ name, size });

describe('checkChosenFile: hints before any call; the server checks the bytes (D-159 §5.1)', () => {
  it('the kind comes from the extension, in any case', () => {
    expect(checkChosenFile(file('stock.xlsx', 10))).toEqual({ kind: 'xlsx' });
    expect(checkChosenFile(file('Stock.CSV', 10))).toEqual({ kind: 'csv' });
  });

  it.each(['old.xls', 'macros.xlsm', 'notes.ods', 'stock', 'stock.xlsx.exe'])(
    '%s gets the file-type message',
    (name) => {
      expect(checkChosenFile(file(name, 10))).toEqual({
        message: importRefusalMessage('IMPORT_FILE_TYPE'),
      });
    },
  );

  it('empty, or over 5 MB, gets the size message; exactly 5 MB is fine', () => {
    const tooLarge = { message: importRefusalMessage('IMPORT_FILE_TOO_LARGE') };
    expect(checkChosenFile(file('a.csv', 0))).toEqual({
      message: 'This file is empty. Choose another file.',
    });
    expect(checkChosenFile(file('a.csv', 5 * 1024 * 1024 + 1))).toEqual(tooLarge);
    expect(checkChosenFile(file('a.csv', 5 * 1024 * 1024))).toEqual({ kind: 'csv' });
  });
});
