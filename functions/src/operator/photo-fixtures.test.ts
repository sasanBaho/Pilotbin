import { describe, expect, it } from 'vitest';

import { BASE_JPEG, GPS_JPEG } from '../features/photos/testdata/fixtures.testkit';
import { BASE_JPEG_BASE64, GPS_JPEG_BASE64 } from './photo-fixtures';

describe('cloud-check-photos fixtures (D-094)', () => {
  it('are the photo test files, byte for byte', () => {
    expect(new Uint8Array(Buffer.from(BASE_JPEG_BASE64, 'base64'))).toEqual(BASE_JPEG);
    expect(new Uint8Array(Buffer.from(GPS_JPEG_BASE64, 'base64'))).toEqual(GPS_JPEG);
  });
});
