import { adjustStockInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { adjustStock as adjust } from '../service/stock';

/** Manifest: class `write`, company-scoped with `adjust_stock` (every member, FR-STK-06, D-083). */
export const adjustStock = defineCallable({
  name: 'adjustStock',
  input: adjustStockInputSchema,
  handler: ({ company, input }) => adjust(company, input),
});
