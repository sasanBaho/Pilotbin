import { saveFile } from '../../lib/save-file';

export const XLSX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The workbook from exportData's answer (base64), saved under the server's file name (D-173). */
export function saveExport(contentBase64: string, fileName: string): void {
  const binary = atob(contentBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  saveFile(new Blob([bytes], { type: XLSX_CONTENT_TYPE }), fileName);
}
