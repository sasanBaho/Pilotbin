/**
 * Where the forms send (set by scripts/build.mjs from firebase/site-apps.json, or the emulators
 * for local builds and the E2E journey). Public values only: a Firebase web config is not secret.
 */
export interface SiteConfig {
  mode: 'cloud' | 'emulator';
  projectId: string;
  apiKey: string;
  appId: string;
  /** reCAPTCHA Enterprise site key for App Check; none in the emulator. */
  appCheckSiteKey: string;
  region: string;
  /** host:port of the Functions emulator (emulator builds only). */
  functionsEmulator: string;
  /** Google Analytics measurement ID (D-209), or '' for no analytics (dev, the emulators). */
  measurementId: string;
}

declare const __SITE_CONFIG__: SiteConfig;

export const SITE_CONFIG: SiteConfig = __SITE_CONFIG__;
