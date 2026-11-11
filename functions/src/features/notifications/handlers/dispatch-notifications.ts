import { systemClock } from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { FUNCTIONS_REGION } from '../../../core/config';
import { logJobFailure } from '../../../core/logger';
import { SCHEDULED_JOBS } from '../../../core/scheduled-jobs';
import { appOriginFor } from '../../billing/service/billing-sessions';
import { resendSender } from '../email-sender';
import {
  NOTIFY_LINK_KEY,
  RESEND_API_KEY,
  validateLinkKey,
  validateResendKey,
} from '../notify-config';
import {
  dispatchNotifications as run,
  findDueDeliveries,
  findPendingEvents,
} from '../service/dispatch';

/**
 * The email dispatcher (D-180 §5): every 5 minutes, one instance handling one run, no retries
 * (a failed run is the next run's work; every step is idempotent). One log line per run with
 * counts only; a failure for one company logs that company's ID and the scrubbed error fields.
 * `dispatchNotifications unauthorized` (Resend refused our key or domain) is for the operator's
 * log-based alert.
 */
export const dispatchNotifications = onSchedule(
  {
    ...SCHEDULED_JOBS.dispatchNotifications,
    region: FUNCTIONS_REGION,
    secrets: [RESEND_API_KEY, NOTIFY_LINK_KEY],
    timeoutSeconds: 300,
    memory: '256MiB',
    maxInstances: 1,
    concurrency: 1,
  },
  async () => {
    const result = await run({
      clock: systemClock,
      findPendingEvents,
      findDueDeliveries,
      sender: () => resendSender(validateResendKey(RESEND_API_KEY.value())),
      linkKey: () => validateLinkKey(NOTIFY_LINK_KEY.value()),
      appOrigin: () => appOriginFor(),
      onFailure: (step, companyId, error) => {
        logJobFailure(`dispatchNotifications ${step}`, companyId, error);
      },
    });
    if (result.unauthorized) logger.error('dispatchNotifications unauthorized', result);
    else logger.info('dispatchNotifications', result);
  },
);
