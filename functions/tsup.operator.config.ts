import { defineConfig } from 'tsup';

/**
 * Operator command lines (D-024, D-069): bundled into scripts/operator/dist, outside this
 * deployed directory, and run with the owner's credentials; never deployed, never callables.
 * @pilotbin/shared and zod are inlined; firebase-admin resolves from scripts/node_modules (the
 * same pinned version as here).
 */
export default defineConfig({
  entry: {
    operator: 'src/operator/bin.ts',
    'cloud-check-trials': 'src/operator/cloud-check-trials.ts',
    'cloud-check-items': 'src/operator/cloud-check-items.ts',
    'cloud-check-photos': 'src/operator/cloud-check-photos.ts',
    'cloud-check-lifecycle': 'src/operator/cloud-check-lifecycle.ts',
    'cloud-check-restock': 'src/operator/cloud-check-restock.ts',
    'cloud-check-imports': 'src/operator/cloud-check-imports.ts',
    'cloud-check-exports': 'src/operator/cloud-check-exports.ts',
    'cloud-check-site-forms': 'src/operator/cloud-check-site-forms.ts',
    'export-site-forms': 'src/operator/site-forms-bin.ts',
    'beta-access': 'src/operator/beta-access-bin.ts',
    'delete-company': 'src/operator/delete-company-bin.ts',
    'cloud-check-deletion': 'src/operator/cloud-check-deletion.ts',
    'delete-user': 'src/operator/delete-user-bin.ts',
    'backfill-analytics': 'src/operator/backfill-analytics-bin.ts',
    'backfill-search': 'src/operator/backfill-search-bin.ts',
  },
  outDir: '../scripts/operator/dist',
  format: ['esm'],
  outExtension: () => ({ js: '.mjs' }),
  platform: 'node',
  target: 'node22',
  clean: true,
  sourcemap: false,
  splitting: false,
  dts: false,
  external: [/^firebase-admin(\/.*)?$/],
  // The import reader's CommonJS libraries (yauzl, sax) call require() for Node's own modules,
  // which an ES module bundle doesn't have: cloud-check-exports reads its files back (D-173).
  banner: {
    js: "import { createRequire as __pilotbinCreateRequire } from 'node:module'; const require = __pilotbinCreateRequire(import.meta.url);",
  },
  noExternal: [/^@pilotbin\//, 'zod'],
});
