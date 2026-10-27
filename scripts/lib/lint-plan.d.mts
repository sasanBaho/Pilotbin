// Types for lint-plan.mjs, so the TypeScript tests can import it.
export declare const PROJECTS: readonly string[];
export declare const HEAP_MB: number;
export declare function tsconfigDirs(root: string, dir?: string, found?: string[]): string[];
export declare function lintRuns(projects?: readonly string[]): string[][];
export declare function failedRuns(
  runs: string[][],
  results: ReadonlyArray<{ status: number | null; signal?: string | null } | undefined>,
): string[];
