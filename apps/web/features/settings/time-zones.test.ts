import { describe, expect, it } from 'vitest';

import { FALLBACK_TIME_ZONES, timeZoneLabel, timeZoneOptions } from './time-zones';

describe('time-zone options (D-068 decision 9)', () => {
  it("uses the browser's list when it has one, plus UTC and the current zone", () => {
    expect(timeZoneOptions('Asia/Tokyo', ['America/Toronto', 'Europe/Paris'])).toEqual([
      'America/Toronto',
      'Asia/Tokyo',
      'Europe/Paris',
      'UTC',
    ]);
  });

  it('falls back to a fixed list when Intl.supportedValuesOf is missing', () => {
    const options = timeZoneOptions('America/Toronto', null);
    expect(options).toHaveLength(FALLBACK_TIME_ZONES.length);
    expect(options).toContain('America/St_Johns');
  });

  it('keeps a current zone the list lacks, drops invalid entries, and sorts', () => {
    const options = timeZoneOptions('Pacific/Chatham', null);
    expect(options).toContain('Pacific/Chatham');
    expect(timeZoneOptions(null, ['Not/AZone', 'UTC'])).toEqual(['UTC']);
    expect(options).toEqual([...options].sort((a, b) => a.localeCompare(b)));
  });

  it('this test runtime lists its zones', () => {
    expect(timeZoneOptions(null).length).toBeGreaterThan(100);
  });

  it('labels without underscores', () => {
    expect(timeZoneLabel('America/St_Johns')).toBe('America/St Johns');
  });
});
