import { z } from 'zod';

import { EXPORT_FILE_NAME_PATTERN } from '../export/file-name';
import {
  EXPORT_FILE_MAX_BYTES,
  EXPORT_HISTORY_CHOICES,
  EXPORT_HISTORY_MAX_ROWS,
} from '../export/limits';
import { requestIdSchema } from './common';
import { companyIdSchema } from './ids';

/**
 * exportData (D-173): managers only. The file is built when asked and comes back in the answer;
 * nothing is stored. `history` is `none` or the period of stock history for the second sheet.
 */
export const exportDataInputSchema = z.strictObject({
  companyId: companyIdSchema,
  requestId: requestIdSchema,
  history: z.enum(EXPORT_HISTORY_CHOICES),
  includeArchived: z.boolean(),
});
export type ExportDataInput = z.input<typeof exportDataInputSchema>;

/** Base64 of the largest file, padding included. */
export const EXPORT_BASE64_MAX_CHARS = Math.ceil(EXPORT_FILE_MAX_BYTES / 3) * 4;

export const exportDataResultSchema = z.strictObject({
  fileName: z.string().regex(EXPORT_FILE_NAME_PATTERN),
  contentBase64: z
    .string()
    .min(4)
    .max(EXPORT_BASE64_MAX_CHARS)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  itemRows: z.number().int().min(0),
  historyRows: z.number().int().min(0).max(EXPORT_HISTORY_MAX_ROWS),
});
export type ExportDataResult = z.infer<typeof exportDataResultSchema>;
