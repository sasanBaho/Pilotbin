import { correctMovementInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { correctMovement as correct } from '../service/correction';

/** Manifest: class `write`, company-scoped with `correct_movements` (managers only, D-091). */
export const correctMovement = defineCallable({
  name: 'correctMovement',
  input: correctMovementInputSchema,
  handler: ({ company, input }) => correct(company, input),
});
