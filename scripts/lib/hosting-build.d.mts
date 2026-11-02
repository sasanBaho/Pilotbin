// Types for hosting-build.mjs, so the TypeScript tests can import it.
export declare function readSite(dir: string): string;
export declare function siteProblems(
  site: string,
  target: string,
  projects: readonly string[],
): string[];
export declare function outDirProblems(outDir: string): string[];
