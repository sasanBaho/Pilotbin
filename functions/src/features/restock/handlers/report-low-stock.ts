import { reportLowStockInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { reportLowStock as report } from '../service/restock';

/** Manifest: class `write`, company-scoped with `report_low_stock` (every member, D-125). */
export const reportLowStock = defineCallable({
  name: 'reportLowStock',
  input: reportLowStockInputSchema,
  handler: ({ company, input }) => report(company, input),
});
