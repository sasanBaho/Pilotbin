import { chromium, type Browser, type BrowserContext } from 'playwright-core';

/**
 * The system Chrome (playwright-core downloads no browsers, D-045). CHROME_PATH overrides the
 * lookup; otherwise Playwright's "chrome" channel finds the standard Google Chrome install
 * (GitHub's ubuntu-24.04 runner has one). `args`: extra Chrome flags (journey 32's fake camera).
 */
export async function launchChrome(args: string[] = []): Promise<Browser> {
  const executablePath = process.env['CHROME_PATH'];
  try {
    return await chromium.launch(
      executablePath
        ? { executablePath, headless: true, args }
        : { channel: 'chrome', headless: true, args },
    );
  } catch (error) {
    throw new Error(
      'E2E needs Google Chrome: install Chrome (stable), or set CHROME_PATH to a Chrome/Chromium ' +
        `executable. playwright-core does not download browsers. Cause: ${
          error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)
        }`,
      { cause: error },
    );
  }
}

export const VIEWPORTS = {
  phone: { width: 360, height: 740 },
  desktop: { width: 1280, height: 800 },
} as const;

/**
 * Every request the page makes must go to this machine (the static site or an emulator). Anything
 * else is aborted and recorded, and the journey fails on it: a journey can never reach, or leave
 * data in, a cloud project.
 */
export async function guardNetwork(context: BrowserContext): Promise<string[]> {
  const blocked: string[] = [];
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'data:' || url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      await route.continue();
      return;
    }
    blocked.push(`${route.request().method()} ${url.origin}${url.pathname}`);
    await route.abort('blockedbyclient');
  });
  return blocked;
}
