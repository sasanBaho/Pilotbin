import { onTaskDispatched } from 'firebase-functions/v2/tasks';

import type { ImportChunkTask } from '@pilotbin/shared';

import { FUNCTIONS_REGION } from '../../../core/config';
import { TASK_FUNCTIONS } from '../../../core/task-functions';
import { pauseImportCommit, runImportChunk } from '../service/commit';

const settings = TASK_FUNCTIONS.importChunk;

/**
 * One task of an import's commit (D-133 §7, D-153): a Cloud Tasks function, not a callable, so no
 * client can invoke it (private: no `invoker`). On its last attempt a failure pauses the job, so a
 * manager can resume it, instead of leaving it committing.
 */
export const importChunk = onTaskDispatched<ImportChunkTask>(
  { ...settings, region: FUNCTIONS_REGION },
  async (request) => {
    try {
      await runImportChunk(request.data);
    } catch (error) {
      if (request.retryCount >= settings.retryConfig.maxAttempts - 1) {
        await pauseImportCommit(request.data, 'retries');
        return;
      }
      throw error;
    }
  },
);
