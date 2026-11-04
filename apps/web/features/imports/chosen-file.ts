import { IMPORT_MAX_FILE_MB, importRefusalMessage, type ImportFileKind } from '@pilotbin/shared';

/**
 * The File step's checks in the browser (D-159 §5.1), before any call: the kind from the
 * extension, and the size against the hard 5 MB ceiling. They are hints only: the server reads
 * the bytes and applies the plan's own cap (§3).
 */
export function checkChosenFile(file: {
  name: string;
  size: number;
}): { kind: ImportFileKind } | { message: string } {
  const extension = /\.([A-Za-z]+)$/.exec(file.name)?.[1]?.toLowerCase();
  if (extension !== 'xlsx' && extension !== 'csv') {
    return { message: importRefusalMessage('IMPORT_FILE_TYPE') };
  }
  if (file.size === 0) return { message: 'This file is empty. Choose another file.' };
  if (file.size > IMPORT_MAX_FILE_MB * 1024 * 1024) {
    return { message: importRefusalMessage('IMPORT_FILE_TOO_LARGE') };
  }
  return { kind: extension };
}
