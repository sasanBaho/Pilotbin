import { onSchedule } from 'firebase-functions/v2/scheduler';

import { FUNCTIONS_REGION } from '../../../core/config';
import { logIntegrityMismatch, logIntegrityRun, logJobFailure } from '../../../core/logger';
import { SCHEDULED_JOBS } from '../../../core/scheduled-jobs';
import { firestoreIntegrityStore } from '../repo/integrity-store';
import { runIntegrityCheck } from '../service/integrity-check';

/**
 * Daily at 03:15 UTC in northamerica-northeast2 (D-092): report-only. One run at a time, like
 * sweepTrials; no retries (the next day checks again). 540 s covers the reads and the one-minute
 * second look.
 */
export const integrityCheck = onSchedule(
  {
    ...SCHEDULED_JOBS.integrityCheck,
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: '256MiB',
    maxInstances: 1,
    concurrency: 1,
  },
  async () => {
    const result = await runIntegrityCheck({
      store: firestoreIntegrityStore,
      now: () => new Date(),
      sleep: (ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }),
      onMismatch: logIntegrityMismatch,
      onFailure: (companyId, error) => {
        logJobFailure('integrityCheck', companyId, error);
      },
    });
    logIntegrityRun(result);
  },
);
