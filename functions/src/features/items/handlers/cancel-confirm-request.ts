import { cancelConfirmRequestInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { cancelConfirmRequest as cancel } from '../service/confirm-requests';

/** Manifest: class `write`, company-scoped with `request_confirmations` (managers, D-093). */
export const cancelConfirmRequest = defineCallable({
  name: 'cancelConfirmRequest',
  input: cancelConfirmRequestInputSchema,
  handler: ({ company, input }) => cancel(company, input),
});
