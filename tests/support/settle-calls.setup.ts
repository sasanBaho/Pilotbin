import { afterEach } from 'vitest';

import { settleCalls } from './callables';

/**
 * After every emulator test: wait for any callable it left running, so no transaction runs on
 * into the next test (support/callables.ts, the CI failure of fe13b4b).
 */
afterEach(async () => {
  await settleCalls();
});
