import { defineConfig } from 'vitest/config';

// Run only through `pnpm test:emulators` (firebase emulators:exec), never against a cloud project.
export default defineConfig({
  test: {
    include: ['integration/**/*.test.ts', 'rules/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
