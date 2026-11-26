// Types for site-build.mjs, so the TypeScript tests can import it.
import type { SdkConfig } from './build-web.mjs';

export declare const SITE_IDS: Readonly<Record<'pilotbin-dev' | 'pilotbin-prod', string>>;
export declare const FUNCTIONS_REGION: string;
export interface SiteBuildConfig {
  mode: 'cloud' | 'emulator';
  projectId: string;
  apiKey: string;
  appId: string;
  appCheckSiteKey: string;
  region: string;
  functionsEmulator: string;
  measurementId: string;
}
export interface SiteAppEntry {
  projectNumber: string;
  appId: string;
  apiKeySha256: string;
  appCheckSiteKey: string;
  storageBucket: string;
  /** Google Analytics (D-209); none: no analytics. */
  measurementId?: string;
}
export declare function cloudConfig(
  projectId: string,
  entry: SiteAppEntry,
  apiKey: string,
): SiteBuildConfig;
export declare function emulatorConfig(
  projectId: string,
  functionsPort: number | string,
): SiteBuildConfig;
export declare function entryProblems(
  projectId: string,
  entry: Partial<SiteAppEntry> | undefined,
): string[];
export declare function siteEntryRows(
  projectId: string,
  sdkConfig: SdkConfig,
  entry: SiteAppEntry | undefined,
): { name: string; firebase: string; entry: string; same: boolean }[];
export declare function siteEntryDraft(sdkConfig: SdkConfig): SiteAppEntry;
export declare function inlineProblems(html: string): string[];
export declare function distProblems(
  dist: string,
  target: string,
  projects: readonly string[],
  siteApps: Record<string, SiteAppEntry>,
): string[];
/** A separate page's source under apps/site/src/pages (D-207). */
export interface PageSource {
  path: string;
  title: string;
  description: string;
  crumb: string;
  main: string;
}
export declare function parsePageSource(source: string, file?: string): PageSource;
export declare function separatePage(indexHtml: string, page: PageSource): string;
