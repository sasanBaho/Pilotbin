/** The most characters of the company's name in an export's file name (D-173). */
export const EXPORT_FILE_COMPANY_MAX = 60;

/**
 * `Pilotbin-<company>-<YYYY-MM-DD>.xlsx` (D-173). The company's name is cleaned so it can't be a
 * path or carry anything a file system or browser would refuse: NFKC; tabs and line breaks become
 * spaces, other control and format characters are removed; `/ \ : * ? " < > |` become spaces; spaces become single dashes; leading and
 * trailing dots and dashes dropped; at most 60 characters. Nothing left gives "Company".
 */
export function exportCompanyPart(companyName: string): string {
  const cleaned = companyName
    .normalize('NFKC')
    .replace(/[\t\n\v\f\r\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .trim()
    .replace(/\s+/gu, '-');
  const trimmed = Array.from(cleaned.replace(/^[.-]+/, ''))
    .slice(0, EXPORT_FILE_COMPANY_MAX)
    .join('')
    .replace(/[.-]+$/, '');
  return trimmed === '' ? 'Company' : trimmed;
}

export function exportFileName(companyName: string, dayKey: string): string {
  return `Pilotbin-${exportCompanyPart(companyName)}-${dayKey}.xlsx`;
}

/** What exportData may answer as a file name (checked on both sides). */
export const EXPORT_FILE_NAME_PATTERN =
  /^Pilotbin-[^/\\:*?"<>|\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]{1,60}-\d{4}-\d{2}-\d{2}\.xlsx$/u;
