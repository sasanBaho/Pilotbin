import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { SITE_CONFIG } from './config';

/**
 * The forms' only network code, loaded on the first submit, so the page makes no third-party
 * request until someone sends a form (marketing-site.md §2). App Check tokens are limited-use:
 * the functions accept each one once (§4).
 */
export type SiteFormName = 'joinWaitlist' | 'sendContactMessage' | 'requestBooking';

let call: ((name: SiteFormName, data: Record<string, unknown>) => Promise<unknown>) | undefined;

function setUp() {
  const app = initializeApp({
    apiKey: SITE_CONFIG.apiKey,
    appId: SITE_CONFIG.appId,
    projectId: SITE_CONFIG.projectId,
  });
  if (SITE_CONFIG.mode === 'cloud') {
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(SITE_CONFIG.appCheckSiteKey),
      isTokenAutoRefreshEnabled: false,
    });
  }
  const functions = getFunctions(app, SITE_CONFIG.region);
  if (SITE_CONFIG.mode === 'emulator') {
    const [host = '127.0.0.1', port = '5001'] = SITE_CONFIG.functionsEmulator.split(':');
    connectFunctionsEmulator(functions, host, Number(port));
  }
  return async (name: SiteFormName, data: Record<string, unknown>) =>
    (await httpsCallable(functions, name, { limitedUseAppCheckTokens: true })(data)).data;
}

export function send(name: SiteFormName, data: Record<string, unknown>): Promise<unknown> {
  call ??= setUp();
  return call(name, data);
}
