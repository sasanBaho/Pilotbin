// Types for hosting-build.mjs, so the TypeScript tests can import it.
/** One entry of firebase/web-apps.json (D-147): a cloud project's public web config. */
export interface WebApp {
  projectNumber: string;
  appId: string;
  apiKeySha256: string;
  appCheckSiteKey: string;
  authDomain: string;
  storageBucket: string;
  appEnv: string;
  appUrl?: string;
  supportEmail?: string;
  /** Google Analytics for Firebase (D-209); none: no analytics. */
  measurementId?: string;
}
export type WebApps = Readonly<Record<string, WebApp>>;
export declare function readSite(dir: string): string;
export declare function fingerprint(apiKey: string): string;
export declare function siteProblems(
  site: string,
  target: string,
  projects: readonly string[],
  webApps: WebApps,
): string[];
export declare function liveOriginProblems(
  origin: string,
  target: string,
  webApps: WebApps,
): string[];
export declare function ignoredSiteKeyLike(site: string, webApps: WebApps): string[];
export declare function webAppsProblems(
  webApps: Readonly<Record<string, object>>,
  projects: readonly string[],
): string[];
export declare function configRows(
  site: string,
  projects: readonly string[],
  webApps: WebApps,
): [string, string][];
export declare function compareRows(
  local: readonly [string, string][],
  live: readonly [string, string][],
): { name: string; local: string; live: string; same: boolean }[];
export declare function crawlSite(
  read: (path: string) => Promise<string | null>,
  limit?: number,
): Promise<string>;
export declare function outDirProblems(outDir: string): string[];
