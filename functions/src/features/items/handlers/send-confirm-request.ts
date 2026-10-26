import { sendConfirmRequestInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { sendConfirmRequest as send } from '../service/confirm-requests';

/** Manifest: class `write`, company-scoped with `request_confirmations` (managers, D-093). */
export const sendConfirmRequest = defineCallable({
  name: 'sendConfirmRequest',
  input: sendConfirmRequestInputSchema,
  handler: ({ company, input }) => send(company, input),
});
