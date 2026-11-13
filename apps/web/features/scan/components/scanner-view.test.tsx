import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import type { QrDetector } from '../detector';
import type { ItemProbe } from '../resolve-scan';
import { SCANNER_MESSAGES as M } from '../scan-messages';
import type { ScannerDeps } from '../use-qr-scanner';
import { PHONE_SCAN_QUERY, ScannerView } from './scanner-view';

const C = 'a'.repeat(32);
const ID = 'abcDEF0123456789wxyz';
const ORIGIN = 'https://app.pilotbin.com';

const push = vi.fn();
const back = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, back }) }));

// jsdom has no media playback: a video that is always "ready" with a no-op play().
const readyState = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState');
beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    get: () => 4,
    configurable: true,
  });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});
afterAll(() => {
  if (readyState !== undefined) {
    Object.defineProperty(HTMLMediaElement.prototype, 'readyState', readyState);
  }
});

const stopTrack = vi.fn();
const stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;

function deps(over: Partial<ScannerDeps> & { codes?: string[] } = {}) {
  const codes = [...(over.codes ?? [])];
  const detector: QrDetector = {
    detect: () => {
      const next = codes.shift();
      return Promise.resolve(next === undefined ? [] : [{ rawValue: next }]);
    },
  };
  const made: ScannerDeps = {
    supported: () => true,
    getUserMedia: vi.fn(() => Promise.resolve(stream)),
    createDetector: () => Promise.resolve(detector),
    probe: vi.fn((): Promise<ItemProbe> => Promise.resolve('active')),
    origins: () => [ORIGIN],
    open: vi.fn(),
    intervalMs: 1,
    ...over,
  };
  return made;
}

async function renderScanner(d: ScannerDeps) {
  const view = render(
    <CompanyContext value={{ companyId: C, role: 'employee' }}>
      <ScannerView deps={d} />
    </CompanyContext>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

async function startAndSettle() {
  fireEvent.click(screen.getByRole('button', { name: M.start }));
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
  });
}

/** The phone check (D-185): a coarse pointer and the narrow layout, or not. */
function asPhone(phone: boolean) {
  const queries: string[] = [];
  window.matchMedia = (query: string) => {
    queries.push(query);
    return { matches: phone, media: query } as MediaQueryList;
  };
  return queries;
}

async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
  });
}

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

beforeEach(() => {
  push.mockReset();
  back.mockReset();
  stopTrack.mockReset();
  // jsdom has no matchMedia: by default not a phone, as on a desktop.
  Reflect.deleteProperty(window, 'matchMedia');
});

describe('the in-app scanner (D-179 §9)', () => {
  it('no camera until a tap; then a label of this company opens its item, and the camera stops', async () => {
    const d = deps({ codes: [`${ORIGIN}/i/?id=${ID}`] });
    const { container } = await renderScanner(d);
    expect(d.getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: M.title })).toBeTruthy();
    await expectNoAxeViolations(container);
    await startAndSettle();
    expect(d.getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    expect(d.probe).toHaveBeenCalledWith(C, ID);
    expect(d.open).toHaveBeenCalledWith(ID);
    expect(stopTrack).toHaveBeenCalled();
  });

  it('a QR that is not a Pilotbin label: said so, nothing read; Scan again', async () => {
    const d = deps({ codes: ['https://evil.example/i/?id=' + ID] });
    await renderScanner(d);
    await startAndSettle();
    expect(screen.getByRole('alert').textContent).toBe(M.notLabel);
    expect(d.probe).not.toHaveBeenCalled();
    expect(d.open).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: M.again })).toBeTruthy();
  });

  it.each(['missing', 'refused', 'inactive'] as const)(
    'an item this company can’t open (%s): the same "not found in this company", nothing else',
    async (probe) => {
      const d = deps({ codes: [`${ORIGIN}/i/?id=${ID}`], probe: () => Promise.resolve(probe) });
      await renderScanner(d);
      await startAndSettle();
      expect(screen.getByRole('alert').textContent).toBe(M.notFound);
      expect(d.open).not.toHaveBeenCalled();
    },
  );

  it('the read fails (offline): a retryable error', async () => {
    const d = deps({
      codes: [`${ORIGIN}/i/?id=${ID}`],
      probe: () => Promise.reject(new Error('x')),
    });
    await renderScanner(d);
    await startAndSettle();
    expect(screen.getByRole('alert').textContent).toBe(M.error);
  });

  it.each([
    ['NotAllowedError', M.camera.denied],
    ['NotFoundError', M.camera.no_camera],
    ['NotReadableError', M.camera.failed],
  ])('the camera refuses (%s): why, and typing the name still works', async (name, text) => {
    const d = deps({
      getUserMedia: () => Promise.reject(Object.assign(new Error('x'), { name })),
    });
    const { container } = await renderScanner(d);
    await startAndSettle();
    expect(screen.getByRole('alert').textContent).toBe(text);
    expect(screen.getByRole('searchbox', { name: M.nameLabel })).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('a browser without a camera API, or whose reader won’t load: unsupported, said so', async () => {
    const a = await renderScanner(deps({ supported: () => false }));
    await startAndSettle();
    expect(screen.getByRole('alert').textContent).toBe(M.camera.unsupported);
    a.unmount();
    await renderScanner(deps({ createDetector: () => Promise.reject(new Error('no wasm')) }));
    await startAndSettle();
    expect(screen.getByRole('alert').textContent).toBe(M.camera.unsupported);
    expect(stopTrack).toHaveBeenCalled();
  });

  it('Stop camera, and a hidden page, turn the camera off', async () => {
    const d = deps();
    await renderScanner(d);
    await startAndSettle();
    fireEvent.click(screen.getByRole('button', { name: M.stop }));
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: M.start })).toBeTruthy();
    await startAndSettle();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    expect(stopTrack).toHaveBeenCalledTimes(2);
  });

  it('"Type the item name instead": Items, searched by that name', async () => {
    await renderScanner(deps());
    fireEvent.change(screen.getByRole('searchbox', { name: M.nameLabel }), {
      target: { value: ' Tiramisu ' },
    });
    fireEvent.click(screen.getByRole('button', { name: M.search }));
    expect(push).toHaveBeenCalledWith(`/c/items/?q=Tiramisu&company=${C}`);
  });
});

describe('on a phone (D-185)', () => {
  it('asks for a coarse pointer and the narrow layout together', async () => {
    const queries = asPhone(true);
    await renderScanner(deps());
    expect(queries).toEqual([PHONE_SCAN_QUERY]);
    expect(PHONE_SCAN_QUERY).toBe('(pointer: coarse) and (max-width: 1023.98px)');
  });

  it('the camera starts as the page opens: no Start camera, nothing to type while it runs, a Close button', async () => {
    asPhone(true);
    const d = deps();
    const { container } = await renderScanner(d);
    await settle();
    expect(d.getUserMedia).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: M.start })).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('link', { name: M.typeInstead })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(M.scanning);
    expect(container.querySelector('video')?.parentElement?.className).toContain('-mx-4');
    await expectNoAxeViolations(container);
    // Close: the camera off, and back where they came from (or Items without history).
    fireEvent.click(screen.getByRole('button', { name: M.close }));
    expect(stopTrack).toHaveBeenCalled();
    expect(push.mock.calls.length + back.mock.calls.length).toBe(1);
  });

  it('a label of this company opens its item, with no tap at all', async () => {
    asPhone(true);
    const d = deps({ codes: [`${ORIGIN}/i/?id=${ID}`] });
    await renderScanner(d);
    await settle();
    expect(d.open).toHaveBeenCalledWith(ID);
    expect(stopTrack).toHaveBeenCalled();
  });

  it.each([
    ['NotAllowedError', M.camera.denied, true],
    ['NotReadableError', M.camera.failed, true],
    ['NotFoundError', M.camera.no_camera, false],
  ])(
    'the camera can’t start (%s): the reason, Try again where it can help, and Type the item name instead',
    async (name, text, retry) => {
      asPhone(true);
      const d = deps({
        getUserMedia: vi.fn(() => Promise.reject(Object.assign(new Error('x'), { name }))),
      });
      const { container } = await renderScanner(d);
      await settle();
      expect(screen.getByRole('alert').textContent).toBe(text);
      const link = screen.getByRole('link', { name: M.typeInstead });
      expect(link.getAttribute('href')).toMatch(new RegExp(`^/c/items/?\\?company=${C}$`));
      const tryAgain = screen.queryByRole('button', { name: M.tryAgain });
      expect(tryAgain !== null).toBe(retry);
      if (tryAgain !== null) {
        fireEvent.click(tryAgain);
        await settle();
        expect(d.getUserMedia).toHaveBeenCalledTimes(2);
      }
      await expectNoAxeViolations(container);
    },
  );

  it('an unsupported browser: the reason and the link, no Try again', async () => {
    asPhone(true);
    await renderScanner(deps({ supported: () => false }));
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(M.camera.unsupported);
    expect(screen.queryByRole('button', { name: M.tryAgain })).toBeNull();
    expect(screen.getByRole('link', { name: M.typeInstead })).toBeTruthy();
  });

  it('after a read that opens nothing: Scan again, and no search', async () => {
    asPhone(true);
    await renderScanner(
      deps({ codes: [`${ORIGIN}/i/?id=${ID}`], probe: () => Promise.resolve('missing') }),
    );
    await settle();
    expect(screen.getByRole('alert').textContent).toBe(M.notFound);
    expect(screen.getByRole('button', { name: M.again })).toBeTruthy();
    expect(screen.queryByRole('link', { name: M.typeInstead })).toBeNull();
  });

  it('hidden: the camera goes off; shown again: back on by itself', async () => {
    asPhone(true);
    const d = deps();
    await renderScanner(d);
    await settle();
    setVisibility('hidden');
    expect(stopTrack).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await settle();
    expect(d.getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toBe(M.scanning);
  });

  it('hidden while the permission prompt is up: the stream that comes late is stopped', async () => {
    asPhone(true);
    let grant: (stream: MediaStream) => void = () => undefined;
    const d = deps({
      getUserMedia: vi.fn(
        () =>
          new Promise<MediaStream>((resolve) => {
            grant = resolve;
          }),
      ),
    });
    await renderScanner(d);
    await settle();
    expect(screen.getByRole('status').textContent).toBe(M.starting);
    setVisibility('hidden');
    grant(stream);
    await settle();
    expect(stopTrack).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await settle();
    expect(d.getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('not a phone (a fine pointer, or the wide layout): Start camera, as before', async () => {
    asPhone(false);
    const d = deps();
    await renderScanner(d);
    await settle();
    expect(d.getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: M.start })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: M.nameLabel })).toBeTruthy();
  });
});
