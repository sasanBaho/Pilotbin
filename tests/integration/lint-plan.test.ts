import { describe, expect, it } from 'vitest';

import {
  failedRuns,
  HEAP_MB,
  lintRuns,
  PROJECTS,
  tsconfigDirs,
} from '../../scripts/lib/lint-plan.mjs';
import { readRepoFile, REPO_ROOT } from '../support/emulators';

/**
 * scripts/lint.mjs (2026-10-27): ESLint per TypeScript project, so CI's 2 GB heap holds one
 * project's program at a time, then once over everything else. These pin the plan; the runner
 * only spawns it.
 */
describe('the lint plan', () => {
  it('every TypeScript project in the repo is in the list', () => {
    expect(tsconfigDirs(REPO_ROOT).sort()).toEqual([...PROJECTS].sort());
  });

  it('one run per project, then one over the rest that skips each project', () => {
    const runs = lintRuns();
    expect(runs.slice(0, PROJECTS.length)).toEqual(PROJECTS.map((project) => [project]));
    expect(runs).toHaveLength(PROJECTS.length + 1);
    const rest = runs.at(-1) ?? [];
    expect(rest[0]).toBe('.');
    const ignored = rest.filter((_, i) => rest[i - 1] === '--ignore-pattern');
    expect(ignored).toEqual(PROJECTS.map((project) => `${project}/**`));
  });

  it("any run that didn't exit 0 fails the whole lint, and all of them run", () => {
    const runs = lintRuns(['a', 'b']);
    expect(failedRuns(runs, [{ status: 0 }, { status: 0 }, { status: 0 }])).toEqual([]);
    expect(failedRuns(runs, [{ status: 1 }, { status: 0 }, { status: 2 }])).toEqual([
      'a (exit 1)',
      '. (exit 2)',
    ]);
    expect(
      failedRuns(runs, [{ status: 0 }, { status: null, signal: 'SIGABRT' }, undefined]),
    ).toEqual(['b (exit SIGABRT)', '. (exit undefined)']);
  });

  it("each run gets the runner's heap, and pnpm lint runs the plan", () => {
    expect(HEAP_MB).toBe(2048);
    const pkg = JSON.parse(readRepoFile('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['lint']).toBe('node scripts/lint.mjs');
  });
});
