// Types for build-web.mjs, so the TypeScript tests can import it.
import type { WebApp } from './hosting-build.mjs';

/** What `firebase apps:sdkconfig WEB` returns for a web app (the fields used here). */
export interface SdkConfig {
  projectId?: string;
  appId?: string;
  storageBucket?: string;
  apiKey?: string;
  authDomain?: string;
  messagingSenderId?: string;
  measurementId?: string;
}
export declare function publicVarNames(envDts: string): string[];
export declare function buildEnv(
  projectId: string,
  entry: WebApp,
  apiKey: string,
  names: readonly string[],
): Record<string, string>;
export declare function parseSdkConfig(stdout: string): SdkConfig;
export declare function sdkConfigProblems(
  sdkConfig: SdkConfig,
  projectId: string,
  entry: WebApp,
): string[];
export declare function entryRows(
  projectId: string,
  sdkConfig: SdkConfig,
  entry: WebApp | undefined,
): { name: string; firebase: string; entry: string; same: boolean }[];
export declare function dirtyProblems(porcelain: string): string[];
