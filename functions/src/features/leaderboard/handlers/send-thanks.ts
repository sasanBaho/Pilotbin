import { sendThanksInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { sendThanks as send } from '../service/thanks';

/** Manifest: class `write`, company-scoped with `thank_leader` (managers, D-201). */
export const sendThanks = defineCallable({
  name: 'sendThanks',
  input: sendThanksInputSchema,
  handler: ({ company, input }) => send(company, input),
});
