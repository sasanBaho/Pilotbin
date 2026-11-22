import { systemClock, updateNotificationSettingsInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { updateNotificationSettings as run } from '../service/settings';

/** Manifest: class `account`, company-scoped with `view_own_notifications` (D-180 §4, §12, D-202). */
export const updateNotificationSettings = defineCallable({
  name: 'updateNotificationSettings',
  input: updateNotificationSettingsInputSchema,
  handler: ({ company, input, requestId }) =>
    run(
      company,
      { stockAlerts: input.stockAlerts, smsStockAlerts: input.smsStockAlerts, requestId },
      { clock: systemClock },
    ),
});
