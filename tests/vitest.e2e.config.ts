import { defineConfig } from 'vitest/config';

// E2E journeys (TEST_STRATEGY §9). Run only through `pnpm test:e2e` (scripts/run-e2e.mjs), which
// builds the site for the test emulators and starts them; never against a cloud project.
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.test.ts'],
    testTimeout: 90_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
