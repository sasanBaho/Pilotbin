import {
  getSmsAlertSettingsInputSchema,
  systemClock,
  updateSmsAlertSettingsInputSchema,
} from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import {
  getSmsAlertSettings as read,
  updateSmsAlertSettings as update,
} from '../service/sms-company';

/**
 * Settings → Notifications → Low-stock texts for the company (D-202). Manifest: class `account`,
 * company-scoped with `manage_settings` (managers); an expansion re-checks `write` itself.
 */
export const getSmsAlertSettings = defineCallable({
  name: 'getSmsAlertSettings',
  input: getSmsAlertSettingsInputSchema,
  handler: ({ company }) => read(company),
});

export const updateSmsAlertSettings = defineCallable({
  name: 'updateSmsAlertSettings',
  input: updateSmsAlertSettingsInputSchema,
  handler: ({ company, input, requestId }) =>
    update(
      company,
      {
        enabled: input.enabled,
        mode: input.mode,
        recipients: input.recipients,
        requestId,
      },
      { clock: systemClock },
    ),
});
