import { describe, expect, it } from 'vitest';

import { BASE_JPEG, GPS_JPEG } from '../features/photos/testdata/fixtures.testkit';
import { checkJpeg } from '../features/photos/service/jpeg';
import {
  appCheckVerdict,
  folderMatches,
  hasExif,
  isGone,
  isRefused,
  raceVerdict,
  TOKEN_URL_DOCUMENTED_STATUS,
} from './photo-check-rules';

/** cloud-check-photos' PASS/FAIL rules (D-094). */
describe('statuses', () => {
  it('refused means 401 or 403; gone means 401, 403 or 404 (production answers 401)', () => {
    expect([200, 201, 401, 403, 404, 500].map(isRefused)).toEqual([
      false,
      false,
      true,
      true,
      false,
      false,
    ]);
    expect([200, 401, 403, 404].map(isGone)).toEqual([false, true, true, true]);
    // Still served, or anything unexpected, is not gone.
    expect([200, 206, 304, 500].map(isGone)).toEqual([false, false, false, false]);
  });

  it('SECURITY §6.4: a tokened URL is documented as served (200)', () => {
    expect(TOKEN_URL_DOCUMENTED_STATUS).toBe(200);
  });
});

describe('appCheckVerdict', () => {
  it('passes only when the request without App Check is refused and the control succeeds', () => {
    expect(appCheckVerdict(401, 200)).toBe(true);
    expect(appCheckVerdict(403, 200)).toBe(true);
    // Served without App Check: enforcement is off.
    expect(appCheckVerdict(200, 200)).toBe('appcheck-not-enforced');
    // The control failed too: the rules (or something else) refused, so nothing is proven.
    expect(appCheckVerdict(403, 403)).toBe('control-refused');
    expect(appCheckVerdict(401, 500)).toBe('control-refused');
  });
});

describe('hasExif', () => {
  it('finds the GPS fixture’s Exif, and none once the server has stripped it', () => {
    expect(hasExif(GPS_JPEG)).toBe(true);
    const stripped = checkJpeg(GPS_JPEG, { maxBytes: 3e6, maxSide: 1600 });
    expect(stripped.ok && hasExif(stripped.bytes)).toBe(false);
    expect(hasExif(BASE_JPEG)).toBe(true);
  });
});

describe('folderMatches', () => {
  it('exactly the photo’s two files, or none without a photo', () => {
    expect(folderMatches('A', ['A/thumb.jpg', 'A/photo.jpg'])).toBe(true);
    expect(folderMatches(undefined, [])).toBe(true);
    expect(folderMatches('A', ['A/photo.jpg'])).toBe(false);
    expect(folderMatches('A', ['A/photo.jpg', 'A/thumb.jpg', 'B/photo.jpg'])).toBe(false);
    expect(folderMatches(undefined, ['A/photo.jpg'])).toBe(false);
  });
});

describe('raceVerdict', () => {
  const files = (id: string) => [`${id}/photo.jpg`, `${id}/thumb.jpg`];
  it('one racer’s photo, its two files, no staging left', () => {
    expect(raceVerdict('A', ['A', 'B'], files('A'), [])).toBe(true);
    expect(raceVerdict('B', ['A', 'B'], files('B'), [])).toBe(true);
  });

  it('fails on anything else', () => {
    expect(raceVerdict(undefined, ['A', 'B'], [], [])).toBe('race-state');
    expect(raceVerdict('C', ['A', 'B'], files('C'), [])).toBe('race-state');
    expect(raceVerdict('A', ['A', 'B'], [...files('A'), ...files('B')], [])).toBe('orphan-files');
    expect(raceVerdict('A', ['A', 'B'], files('B'), [])).toBe('orphan-files');
    expect(raceVerdict('A', ['A', 'B'], files('A'), ['B/photo.jpg'])).toBe('staging-left');
  });
});
