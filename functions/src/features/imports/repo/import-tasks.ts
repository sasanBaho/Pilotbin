import type { ImportChunkTask } from '@pilotbin/shared';
import { getFunctions } from 'firebase-admin/functions';

import { FUNCTIONS_REGION } from '../../../core/config';

/**
 * The commit's task queue (D-133 §7, D-153). Each task is named from its job, chain and place
 * (`imp-{jobId}-{round}-{n}`), so enqueuing the same task twice makes one task: Cloud Tasks refuses
 * a known name, and that refusal is the answer "already there", not a failure.
 */
export interface ImportTasks {
  enqueue(task: ImportChunkTask): Promise<void>;
}

export const importChunkTaskId = (task: ImportChunkTask) =>
  `imp-${task.jobId}-${String(task.round)}-${String(task.n)}`;

const alreadyThere = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'functions/task-already-exists';

export const cloudImportTasks: ImportTasks = {
  async enqueue(task) {
    const queue = getFunctions().taskQueue<ImportChunkTask>(
      `locations/${FUNCTIONS_REGION}/functions/importChunk`,
    );
    try {
      await queue.enqueue(task, { id: importChunkTaskId(task) });
    } catch (error) {
      if (!alreadyThere(error)) throw error;
    }
  },
};
