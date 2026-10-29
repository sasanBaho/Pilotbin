import { z } from 'zod';

/**
 * An order's arrival estimate as typed (Phase 6, D-125): a calendar date in the company's time
 * zone and an optional 24-hour time. Stored as typed, so "arrives Thu 5 Nov" stays exact; the
 * instant it becomes overdue is stored beside it (`overdueFrom`).
 */
export const arrivalDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (key) => {
      const [y, m, d] = key.split('-').map(Number) as [number, number, number];
      const date = new Date(Date.UTC(y, m - 1, d));
      return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
    },
    { error: 'Not a calendar date.' },
  );

export const arrivalTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
