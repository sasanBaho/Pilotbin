import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import type { QrDetector } from '../detector';
import type { ItemProbe } from '../resolve-scan';
import { SCANNER_MESSAGES as M } from '../scan-messages';
import type { ScannerDeps } from '../use-qr-scanner';
import { ScannerView } from './scanner-view';

const C = 'a'.repeat(32);
const ID = 'abcDEF0123456789wxyz';
const ORIGIN = 'https://app.pilotbin.com';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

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

beforeEach(() => {
  push.mockReset();
  stopTrack.mockReset();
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
