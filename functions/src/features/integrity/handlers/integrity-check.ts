import { onSchedule } from 'firebase-functions/v2/scheduler';

import { FUNCTIONS_REGION } from '../../../core/config';
import {
  logIntegrityMismatch,
  logIntegrityMismatchesOverCap,
  logIntegrityRun,
  logJobFailure,
} from '../../../core/logger';
import { SCHEDULED_JOBS } from '../../../core/scheduled-jobs';
import { firestoreIntegrityStore } from '../repo/integrity-store';
import { runIntegrityJob } from '../service/integrity-check';

/**
 * Twice a day, 03:15 and 15:15 Toronto time, in northamerica-northeast2 (D-175; D-092 ran it
 * daily): report-only. One run at a time, like sweepTrials; no retries (the next run checks
 * again). 540 s covers the reads and the one-minute second look. Private: no invoker, so only
 * Cloud Scheduler runs it (RELEASE_RUNBOOK §4).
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
    await runIntegrityJob({
      store: firestoreIntegrityStore,
      now: () => new Date(),
      sleep: (ms) =>
        new Promise((resolve) => {
          setTimeout(resolve, ms);
        }),
      onMismatch: logIntegrityMismatch,
      onMismatchesOverCap: logIntegrityMismatchesOverCap,
      onFailure: (companyId, error) => {
        logJobFailure('integrityCheck', companyId, error);
      },
      onCompleted: logIntegrityRun,
    });
  },
);
