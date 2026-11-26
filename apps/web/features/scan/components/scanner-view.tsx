'use client';

import type { CompanyId } from '@pilotbin/shared';
import { X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { TextField } from '../../../components/ui/text-field';
import { track } from '../../../lib/analytics/analytics';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { scanOrigin } from '../item-link';
import { probeItem } from '../queries/use-scan-result';
import { SCANNER_MESSAGES } from '../scan-messages';
import { defaultScannerDeps, useQrScanner, type ScannerDeps } from '../use-qr-scanner';

/**
 * A phone (D-185): a touch-first (coarse) pointer **and** the narrow layout, below 1024 px, where
 * the bottom bar shows. Both, so a touch laptop or a tablet in its wide layout keeps the Start
 * camera button. Decided once when the page opens, so turning the phone never restarts it.
 */
export const PHONE_SCAN_QUERY = '(pointer: coarse) and (max-width: 1023.98px)';

function usePhoneScan(): boolean | null {
  const [phone, setPhone] = useState<boolean | null>(null);
  useEffect(() => {
    setPhone(
      typeof window.matchMedia === 'function' && window.matchMedia(PHONE_SCAN_QUERY).matches,
    );
  }, []);
  return phone;
}

/** Camera problems a second try can fix (allowed in settings; the camera freed by another app). */
const RETRYABLE = new Set(['denied', 'failed']);

/**
 * /c/scan/ (D-179 §9): every member scans a label with the camera and lands on the item's page,
 * as from the phone's Camera app. Only this company's items open.
 *
 * - **On a phone** (D-185): the camera starts as the page opens, full width, with **Close**
 *   (back where they came from). While it runs there is nothing else to tap. If it can't start,
 *   the reason, **Try again** where a second try can help, and **Type the item name instead**.
 * - **Elsewhere:** **Start camera**, and the search by name below, as before.
 *
 * Either way the camera stops when a code is read, when the page is hidden and when it is left;
 * on a phone it comes back on by itself when the page is shown again.
 */
export function ScannerView({ deps }: { deps?: ScannerDeps }) {
  const { companyId } = useActiveCompany();
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const phone = usePhoneScan();
  const live = useMemo(
    () =>
      deps ??
      defaultScannerDeps(
        probeItem,
        () => [...new Set([scanOrigin(), window.location.origin])],
        (itemId) => {
          track('qr_scanned', {});
          router.push(companyHref(companyId, 'item', { item: itemId, from: 'scan' }));
        },
      ),
    [deps, companyId, router],
  );
  const { state, start, stop } = useQrScanner(companyId, video, live, {
    resumeWhenShown: phone === true,
  });
  useEffect(() => {
    if (phone === true) start();
  }, [phone, start]);
  const M = SCANNER_MESSAGES;
  const cameraOn = state.kind === 'starting' || state.kind === 'scanning';

  const message =
    state.kind === 'camera'
      ? { tone: state.problem === 'failed' ? 'error' : 'warning', text: M.camera[state.problem] }
      : state.kind === 'not_label'
        ? { tone: 'warning', text: M.notLabel }
        : state.kind === 'not_found'
          ? { tone: 'warning', text: M.notFound }
          : state.kind === 'error'
            ? { tone: 'error', text: M.error }
            : null;

  function close() {
    stop();
    if (window.history.length > 1) router.back();
    else router.push(companyHref(companyId, 'items'));
  }

  const heading = (
    <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
      {M.title}
    </h1>
  );
  const status = (
    <p role="status" className="text-fg-muted empty:hidden">
      {state.kind === 'starting'
        ? M.starting
        : state.kind === 'scanning'
          ? M.scanning
          : state.kind === 'checking'
            ? M.checking
            : ''}
    </p>
  );
  const alert =
    message !== null ? (
      <FormAlert tone={message.tone as 'warning' | 'error'}>{message.text}</FormAlert>
    ) : null;
  // One video element in both layouts: the stream is attached to it.
  const camera = (
    <div
      className={
        phone === true
          ? `-mx-4 overflow-hidden bg-surface-sunken ${cameraOn ? '' : 'hidden'}`
          : `overflow-hidden rounded-card border border-border bg-surface-sunken ${cameraOn ? '' : 'hidden'}`
      }
    >
      <video
        ref={video}
        aria-label={M.video}
        muted
        playsInline
        className={`block w-full object-cover ${phone === true ? 'aspect-[3/4]' : 'aspect-[4/3]'}`}
      />
    </div>
  );

  if (phone === true) {
    const cantStart = state.kind === 'camera';
    const afterRead =
      state.kind === 'not_label' || state.kind === 'not_found' || state.kind === 'error';
    return (
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          {heading}
          <button
            type="button"
            onClick={close}
            className="inline-flex min-h-12 flex-none items-center gap-2 rounded-full border border-control-border bg-surface px-4 font-bold text-fg hover:bg-surface-sunken"
          >
            <Icon icon={X} className="size-5" strokeWidth={2.4} />
            {M.close}
          </button>
        </div>
        {cameraOn ? <p className="text-fg">{M.intro}</p> : null}
        {camera}
        {status}
        {alert}
        {afterRead ? <Button onClick={start}>{M.again}</Button> : null}
        {cantStart && RETRYABLE.has(state.problem) ? (
          <Button onClick={start}>{M.tryAgain}</Button>
        ) : null}
        {cantStart ? (
          <Link
            href={companyHref(companyId, 'items')}
            className="inline-flex min-h-12 items-center justify-center rounded-full border border-control-border bg-surface px-5 font-bold text-fg hover:bg-surface-sunken"
          >
            {M.typeInstead}
          </Link>
        ) : null}
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-5">
      {heading}
      <p className="text-fg">{M.intro}</p>
      {camera}
      {status}
      {alert}
      {phone === null ? null : cameraOn ? (
        <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={stop}>
          {M.stop}
        </Button>
      ) : state.kind !== 'checking' ? (
        <Button className="sm:w-auto sm:self-start" onClick={start}>
          {state.kind === 'idle' ? M.start : M.again}
        </Button>
      ) : null}
      {phone === null ? null : <TypeInstead companyId={companyId} />}
    </main>
  );
}

/** "Type the item name instead": Items, searched by that name (the list's own `q`). */
function TypeInstead({ companyId }: { companyId: CompanyId }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const M = SCANNER_MESSAGES;
  function submit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = name.trim();
    router.push(companyHref(companyId, 'items', q === '' ? {} : { q }));
  }
  return (
    <form
      onSubmit={submit}
      aria-labelledby="scan-type-instead"
      className="flex flex-col gap-3 border-t border-border pt-5"
    >
      <h2 id="scan-type-instead" className="text-lg font-extrabold tracking-tight text-fg">
        {M.typeInstead}
      </h2>
      <TextField
        label={M.nameLabel}
        type="search"
        value={name}
        onChange={(event) => {
          setName(event.target.value);
        }}
      />
      <Button type="submit" variant="secondary" className="sm:w-auto sm:self-start">
        {M.search}
      </Button>
    </form>
  );
}
