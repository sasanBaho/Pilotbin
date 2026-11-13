'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import type { ItemProbe } from './resolve-scan';
import { createQrDetector, type QrDetector } from './detector';
import { cameraProblem, cameraSupported, readScannedCode, type CameraProblem } from './scan-code';

export type ScannerState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'scanning' }
  | { kind: 'camera'; problem: CameraProblem }
  | { kind: 'checking' }
  | { kind: 'not_label' }
  | { kind: 'not_found' }
  | { kind: 'error' };

export interface ScannerDeps {
  supported: () => boolean;
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createDetector: () => Promise<QrDetector>;
  /** The item in this company only: one read, the rules decide (another company's is refused). */
  probe: (companyId: CompanyId, itemId: string) => Promise<ItemProbe>;
  /** The addresses our labels carry (scanOrigin() and this page's origin). */
  origins: () => string[];
  open: (itemId: string) => void;
  intervalMs: number;
}

/**
 * The in-app scanner (D-179 §9): the camera only after a tap, never on page load; a frame looked at
 * every `intervalMs`; the stream stopped as soon as a code is read, when the page is hidden, and
 * when the page goes. `deps` must be stable (memoised by the caller). A Pilotbin label is looked up **in this company only**: an item of another
 * company, an archived one or none at all is the same "not found in this company".
 */
export function useQrScanner(
  companyId: CompanyId,
  video: RefObject<HTMLVideoElement | null>,
  deps: ScannerDeps,
  /**
   * Phones (D-185): the camera, stopped because the page was hidden, starts again when it is
   * shown; elsewhere it waits for a tap on Start camera.
   */
  options: { resumeWhenShown?: boolean } = {},
): { state: ScannerState; start: () => void; stop: () => void } {
  const [state, setState] = useState<ScannerState>({ kind: 'idle' });
  const stream = useRef<MediaStream | null>(null);
  const stoppedByHiding = useRef(false);
  /** A start waiting for getUserMedia (the permission prompt may be up). */
  const pending = useRef(false);
  const resumeWhenShown = options.resumeWhenShown === true;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const run = useRef(0);

  const release = useCallback(() => {
    run.current += 1;
    pending.current = false;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
    if (video.current !== null) video.current.srcObject = null;
  }, [video]);

  const stop = useCallback(() => {
    release();
    setState({ kind: 'idle' });
  }, [release]);

  const found = useCallback(
    async (raw: string) => {
      const d = deps;
      const code = readScannedCode(raw, d.origins());
      if (code.kind === 'not_label') {
        setState({ kind: 'not_label' });
        return;
      }
      setState({ kind: 'checking' });
      try {
        const probe = await d.probe(companyId, code.itemId);
        if (probe === 'active') d.open(code.itemId);
        else setState({ kind: 'not_found' });
      } catch {
        setState({ kind: 'error' });
      }
    },
    [companyId, deps],
  );

  const start = useCallback(() => {
    const d = deps;
    release();
    const mine = run.current;
    if (!d.supported()) {
      setState({ kind: 'camera', problem: 'unsupported' });
      return;
    }
    setState({ kind: 'starting' });
    pending.current = true;
    void (async () => {
      let detector: QrDetector;
      try {
        const media = await d.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (mine !== run.current) {
          for (const track of media.getTracks()) track.stop();
          return;
        }
        pending.current = false;
        stream.current = media;
        const element = video.current;
        if (element !== null) {
          element.srcObject = media;
          try {
            await element.play();
          } catch {
            // Autoplay refused or not available: `muted` and `playsInline` make it rare, and the
            // reader still sees frames once the person taps.
          }
        }
      } catch (error) {
        if (mine === run.current) {
          pending.current = false;
          setState({ kind: 'camera', problem: cameraProblem(error) });
        }
        return;
      }
      try {
        detector = await d.createDetector();
      } catch {
        // The reader couldn't load (an old browser without WebAssembly, or offline).
        release();
        setState({ kind: 'camera', problem: 'unsupported' });
        return;
      }
      if (mine !== run.current) return;
      setState({ kind: 'scanning' });
      const look = async () => {
        if (mine !== run.current) return;
        const element = video.current;
        if (element !== null && element.readyState >= 2) {
          const codes = await detector.detect(element).catch(() => []);
          if (mine !== run.current) return;
          const [first] = codes;
          if (first !== undefined) {
            release();
            await found(first.rawValue);
            return;
          }
        }
        timer.current = setTimeout(() => void look(), d.intervalMs);
      };
      void look();
    })();
  }, [deps, found, release, video]);

  // Hidden (another app, the lock screen): the camera goes off. Shown again: back on by itself on
  // a phone (`resumeWhenShown`), otherwise only after a tap.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        // On, or still starting (a permission prompt up): off, and a late stream is dropped.
        if (stream.current !== null || pending.current) {
          stoppedByHiding.current = true;
          stop();
        }
      } else if (stoppedByHiding.current) {
        stoppedByHiding.current = false;
        if (resumeWhenShown) start();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [resumeWhenShown, start, stop]);

  // Leaving the page: the camera goes off.
  useEffect(() => release, [release]);

  return { state, start, stop };
}

/** The real camera, reader and item read. */
export function defaultScannerDeps(
  probe: ScannerDeps['probe'],
  origins: () => string[],
  open: (itemId: string) => void,
): ScannerDeps {
  return {
    supported: () => cameraSupported(),
    getUserMedia: (constraints) => navigator.mediaDevices.getUserMedia(constraints),
    createDetector: () => createQrDetector(),
    probe,
    origins,
    open,
    intervalMs: 250,
  };
}
