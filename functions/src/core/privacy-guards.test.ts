import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Source scans for statements the Privacy policy makes (D-187, 2026-11-13). Each fails when code
 * changes what the page says, so the page is updated in the same change.
 */
const SRC = new URL('..', import.meta.url).pathname;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.ts$/.test(name) && !/\.test\.ts$|\.testkit\.ts$/.test(name) ? [path] : [];
  });
}

const FILES = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path),
  text: readFileSync(path, 'utf8'),
}));
const matching = (pattern: RegExp, under = '') =>
  FILES.filter((f) => f.path.startsWith(under) && pattern.test(f.text))
    .map((f) => f.path)
    .sort();

describe('privacy statements the code must keep true', () => {
  it('"we don\'t keep a copy" of an export: the export code never touches Storage', () => {
    expect(FILES.some((f) => f.path.startsWith('features/exports/'))).toBe(true);
    expect(
      matching(
        /storageBucket|getStorage|firebase-admin\/storage|\.file\(|getSignedUrl/u,
        'features/exports/',
      ),
    ).toEqual([]);
  });

  it('our log lines leave out emails: only these reviewed files write logs', () => {
    // A new file here is reviewed for what it logs (IDs, codes, counts, scrubbed errors only).
    expect(matching(/from 'firebase-functions\/logger'/u)).toEqual([
      'core/logger.ts',
      'core/rate-limit.ts',
      'features/billing/service/webhook-request.ts',
      'features/billing/stripe-gateway.ts',
      'features/imports/service/commit.ts',
      'features/imports/service/import-jobs.ts',
      'features/items/service/confirm-requests.ts',
      'features/items/service/cost-added.ts', // D-195: the outcome and the item ID only
      'features/items/service/usage-costs.ts', // D-195: the outcome and the movement ID only
      'features/notifications/handlers/dispatch-notifications.ts',
      'features/notifications/handlers/twilio-inbound.ts',
      'features/notifications/service/resend-webhook.ts',
      'features/photos/service/photos.ts',
      'features/restock/service/restock.ts',
    ]);
    expect(matching(/\bconsole\.(log|info|warn|error|debug)\(/u, 'features/')).toEqual([]);
  });

  it('no waitlist or launch email (D-186): one sender, used by the alerts and the Book page', () => {
    expect(matching(/api\.resend\.com|resendSender\(/u)).toEqual([
      'features/notifications/email-sender.ts',
      'features/notifications/handlers/dispatch-notifications.ts',
      'features/site-forms/handlers/request-booking.ts',
    ]);
    // D-203: the Book page's email goes only to our own inbox, and its code never reads the
    // waitlist.
    const booking = FILES.find((f) => f.path === 'features/site-forms/service/booking.ts');
    expect(booking?.text.match(/\bto: [^,\n]+/gu)).toEqual(['to: BOOKING_NOTIFY_TO']);
    expect(booking?.text).not.toMatch(/siteWaitlist/u);
    expect(
      FILES.find((f) => f.path === 'features/site-forms/service/booking-email.ts')?.text,
    ).toContain("BOOKING_NOTIFY_TO = 'hello@pilotbin.com'");
    // The waitlist is read only by its form, the operator export/delete tools, deletion and
    // the cloud check; never by anything that sends.
    const readers = matching(/siteWaitlist/u);
    expect(readers.filter((p) => p.startsWith('features/notifications/'))).toEqual([]);
    expect(readers).toEqual([
      'features/site-forms/service/site-forms.ts',
      'features/site-forms/service/waitlist-id.ts',
      'operator/cloud-check-site-forms.ts',
      'operator/deletion-store.ts',
      'operator/site-forms.ts',
    ]);
  });
});
