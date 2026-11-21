import { dismissThanksInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { dismissThanks as dismiss } from '../service/thanks';

/** Manifest: class `write`, company-scoped with `view_own_notifications` (every member, D-201). */
export const dismissThanks = defineCallable({
  name: 'dismissThanks',
  input: dismissThanksInputSchema,
  handler: ({ company }) => dismiss(company),
});
