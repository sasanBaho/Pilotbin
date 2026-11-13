'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextField } from '../../../components/ui/text-field';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { scanOrigin } from '../item-link';
import { probeItem } from '../queries/use-scan-result';
import { SCANNER_MESSAGES } from '../scan-messages';
import { defaultScannerDeps, useQrScanner, type ScannerDeps } from '../use-qr-scanner';

/**
 * /c/scan/ (D-179 §9): every member scans a label with the camera and lands on the item's page,
 * as from the phone's Camera app. Only this company's items open. Without a usable camera, the
 * page says why and offers a search by name (Items with the name as its search).
 */
export function ScannerView({ deps }: { deps?: ScannerDeps }) {
  const { companyId } = useActiveCompany();
  const router = useRouter();
  const video = useRef<HTMLVideoElement>(null);
  const live = useMemo(
    () =>
      deps ??
      defaultScannerDeps(
        probeItem,
        () => [...new Set([scanOrigin(), window.location.origin])],
        (itemId) => {
          router.push(companyHref(companyId, 'item', { item: itemId, from: 'scan' }));
        },
      ),
    [deps, companyId, router],
  );
  const { state, start, stop } = useQrScanner(companyId, video, live);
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

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-5">
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
        {M.title}
      </h1>
      <p className="text-fg">{M.intro}</p>
      <div
        className={`overflow-hidden rounded-card border border-border bg-surface-sunken ${cameraOn ? '' : 'hidden'}`}
      >
        <video
          ref={video}
          aria-label={M.video}
          muted
          playsInline
          className="block aspect-[4/3] w-full object-cover"
        />
      </div>
      <p role="status" className="text-fg-muted empty:hidden">
        {state.kind === 'starting'
          ? M.starting
          : state.kind === 'scanning'
            ? M.scanning
            : state.kind === 'checking'
              ? M.checking
              : ''}
      </p>
      {message !== null ? (
        <FormAlert tone={message.tone as 'warning' | 'error'}>{message.text}</FormAlert>
      ) : null}
      {cameraOn ? (
        <Button variant="secondary" className="sm:w-auto sm:self-start" onClick={stop}>
          {M.stop}
        </Button>
      ) : state.kind !== 'checking' ? (
        <Button className="sm:w-auto sm:self-start" onClick={start}>
          {state.kind === 'idle' ? M.start : M.again}
        </Button>
      ) : null}
      <TypeInstead companyId={companyId} />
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
