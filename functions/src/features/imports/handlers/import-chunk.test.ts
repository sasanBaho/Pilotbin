import { describe, expect, it } from 'vitest';

import { TASK_FUNCTIONS } from '../../../core/task-functions';
import { importChunk } from './import-chunk';

/** importChunk is a Cloud Tasks function, never a callable or a public endpoint (D-153). */
describe('importChunk (D-133 §7, D-153)', () => {
  const endpoint = (importChunk as unknown as { __endpoint: Record<string, unknown> }).__endpoint;

  it('is triggered by its task queue only: no callable or HTTPS trigger', () => {
    expect(endpoint).toHaveProperty('taskQueueTrigger');
    expect(endpoint).not.toHaveProperty('callableTrigger');
    expect(endpoint).not.toHaveProperty('httpsTrigger');
  });

  it('is private: no invoker, so no allUsers (RELEASE_RUNBOOK §4 lists it as private)', () => {
    const trigger = endpoint['taskQueueTrigger'] as Record<string, unknown>;
    expect(trigger['invoker']).toBeUndefined();
    expect(JSON.stringify(endpoint)).not.toContain('public');
  });

  it('runs in the functions region with the queue settings chosen in TASK_FUNCTIONS', () => {
    expect(endpoint['region']).toEqual(['northamerica-northeast2']);
    expect(endpoint).toMatchObject({ timeoutSeconds: 300, availableMemoryMb: 1024 });
    expect(endpoint['taskQueueTrigger']).toMatchObject({
      retryConfig: TASK_FUNCTIONS.importChunk.retryConfig,
      rateLimits: TASK_FUNCTIONS.importChunk.rateLimits,
    });
  });
});
