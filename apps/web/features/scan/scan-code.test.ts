import { describe, expect, it } from 'vitest';

import { cameraProblem, cameraSupported, readScannedCode } from './scan-code';

const ID = 'abcDEF0123456789wxyz';
const ORIGINS = ['https://app.pilotbin.com', 'https://staging.pilotbin.com'];

describe('readScannedCode: only our own label shape (D-179 §9)', () => {
  it.each([
    `https://app.pilotbin.com/i/?id=${ID}`,
    `https://staging.pilotbin.com/i/?id=${ID}`,
    `https://app.pilotbin.com/i?id=${ID}`,
    `  https://app.pilotbin.com/i/?id=${ID}&from=label  `,
  ])('a label: %s', (raw) => {
    expect(readScannedCode(raw, ORIGINS)).toEqual({ kind: 'item', itemId: ID });
  });

  it.each([
    ['another site', `https://evil.example/i/?id=${ID}`],
    ['a look-alike host', `https://app.pilotbin.com.evil.example/i/?id=${ID}`],
    ['http', `http://app.pilotbin.com/i/?id=${ID}`],
    ['another path', `https://app.pilotbin.com/c/items/item/?item=${ID}`],
    ['no ID', 'https://app.pilotbin.com/i/'],
    ['a bad ID', 'https://app.pilotbin.com/i/?id=../x'],
    ['two IDs', `https://app.pilotbin.com/i/?id=${ID}&id=${ID}`],
    ['plain text', ID],
    ['a Wi-Fi code', 'WIFI:S:Shop;T:WPA;P:secret;;'],
    ['javascript', `javascript:alert(1)//https://app.pilotbin.com/i/?id=${ID}`],
  ])('not a label: %s', (_, raw) => {
    expect(readScannedCode(raw, ORIGINS)).toEqual({ kind: 'not_label' });
  });
});

describe('camera problems', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['SecurityError', 'denied'],
    ['NotFoundError', 'no_camera'],
    ['OverconstrainedError', 'no_camera'],
    ['NotSupportedError', 'unsupported'],
    ['TypeError', 'unsupported'],
    ['NotReadableError', 'failed'],
  ])('%s → %s', (name, problem) => {
    expect(cameraProblem(Object.assign(new Error('x'), { name }))).toBe(problem);
  });

  it('a camera needs a secure page and getUserMedia', () => {
    const getUserMedia = () => Promise.resolve();
    expect(
      cameraSupported({ isSecureContext: true, navigator: { mediaDevices: { getUserMedia } } }),
    ).toBe(true);
    expect(
      cameraSupported({ isSecureContext: false, navigator: { mediaDevices: { getUserMedia } } }),
    ).toBe(false);
    expect(cameraSupported({ isSecureContext: true, navigator: {} })).toBe(false);
  });
});
