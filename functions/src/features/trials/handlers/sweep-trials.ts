import { systemClock } from '@pilotbin/shared';
import { onSchedule } from 'firebase-functions/v2/scheduler';

import { db } from '../../../core/admin';
import { FUNCTIONS_REGION } from '../../../core/config';
import { logJobFailure, logJobRun } from '../../../core/logger';
import { SCHEDULED_JOBS } from '../../../core/scheduled-jobs';
import { findOverdue, sweepTrials as runSweep } from '../service/sweep-trials';

/**
 * Hourly at :05 UTC in northamerica-northeast2 (D-065, D-069 decision 11). No retries: a failed
 * run is simply the next hour's work, and every step is idempotent. One instance at a time.
 */
export const sweepTrials = onSchedule(
  {
    ...SCHEDULED_JOBS.sweepTrials,
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: '256MiB',
    maxInstances: 1,
  },
  async () => {
    const result = await runSweep(
      {},
      {
        clock: systemClock,
        firestore: db,
        findOverdue,
        onFailure: (companyId, error) => {
          logJobFailure('sweepTrials', companyId, error);
        },
      },
    );
    logJobRun('sweepTrials', result);
  },
);
