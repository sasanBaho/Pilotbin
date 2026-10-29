import { sendFollowUpInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { sendFollowUp as followUp } from '../service/restock';

/** Manifest: class `write`, company-scoped with `send_follow_up` (every member, D-125). */
export const sendFollowUp = defineCallable({
  name: 'sendFollowUp',
  input: sendFollowUpInputSchema,
  handler: ({ company, input }) => followUp(company, input),
});
