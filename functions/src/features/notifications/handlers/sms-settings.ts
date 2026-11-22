import {
  confirmSmsVerificationInputSchema,
  getSmsStatusInputSchema,
  removeSmsPhoneInputSchema,
  startSmsVerificationInputSchema,
  systemClock,
} from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';
import { secretManagerReader } from '../../../core/runtime-secrets';
import { NOTIFY_LINK_KEY, validateLinkKey } from '../notify-config';
import { smsSenderFrom } from '../sms-config';
import {
  confirmSmsVerification as confirm,
  getSmsStatus as status,
  removeSmsPhone as remove,
  startSmsVerification as start,
} from '../service/sms-settings';

/**
 * Settings → My notifications → texts (D-180 §12, slice S1), and an employee's Text alerts (D-202).
 * Manifest: class `account`, company-scoped with `view_own_notifications` (any member). Twilio's credentials are read from Secret
 * Manager only when a code is sent, never bound here (core/runtime-secrets.ts).
 */
const secrets = secretManagerReader();

export const getSmsStatus = defineCallable({
  name: 'getSmsStatus',
  input: getSmsStatusInputSchema,
  handler: ({ company }) => status(company, { clock: systemClock }),
});

export const startSmsVerification = defineCallable({
  name: 'startSmsVerification',
  input: startSmsVerificationInputSchema,
  secrets: [NOTIFY_LINK_KEY],
  handler: ({ company, input }) =>
    start(
      company,
      { phone: input.phone },
      {
        clock: systemClock,
        sender: () => smsSenderFrom(secrets),
        linkKey: () => validateLinkKey(NOTIFY_LINK_KEY.value()),
      },
    ),
});

export const confirmSmsVerification = defineCallable({
  name: 'confirmSmsVerification',
  input: confirmSmsVerificationInputSchema,
  handler: ({ company, input, requestId }) =>
    confirm(
      company,
      { code: input.code, consentVersion: input.consentVersion, requestId },
      { clock: systemClock },
    ),
});

export const removeSmsPhone = defineCallable({
  name: 'removeSmsPhone',
  input: removeSmsPhoneInputSchema,
  handler: ({ company, requestId }) => remove(company, { requestId }, { clock: systemClock }),
});
