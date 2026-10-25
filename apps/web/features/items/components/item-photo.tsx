'use client';

import type { AttachItemPhotoResult, CompanyId, ItemDoc } from '@pilotbin/shared';
import { Image as ImageIcon, ImagePlus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { newRequestId } from '../../../lib/ids';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { removeItemPhoto } from '../api/items-client';
import { photoMessage, PHOTO_MESSAGES } from '../photos/photo-messages';
import type { EncodedPhoto } from '../photos/encode-photo';
import { newUploadSession, type UploadSession } from '../photos/upload-photo';
import { phaseText, usePhotoUpload } from '../photos/use-photo-upload';

interface Prepared {
  encoded: EncodedPhoto;
  session: UploadSession;
}

type ShownPhoto = AttachItemPhotoResult['photo'] | undefined;

/**
 * The item's photo (D-094), for every member: the full photo (its alt text is the item's name) in
 * a box sized from its own dimensions, so the page doesn't jump, or a neutral placeholder.
 * - **Add or Replace:** any picture the browser can open; on a phone the picker offers the
 *   camera and the library. It is re-encoded here, uploaded, then checked by the server.
 * - **Remove:** after a confirmation.
 *
 * Progress and results are announced in a live region; a refusal is an alert that takes focus.
 * Without `canChange` (an archived item, or no write access), the photo shows with no controls.
 */
export function ItemPhoto({
  companyId,
  itemId,
  itemName,
  photo,
  canChange,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  itemId: string;
  itemName: string;
  photo: ItemDoc['photo'];
  canChange: boolean;
  onEntitlementChange: () => void;
}) {
  const [shown, setShown] = useState<ShownPhoto>(photo);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  /** A photo whose upload failed, kept with its session for "Try again". */
  const [pending, setPending] = useState<Prepared | null>(null);
  const { phase, setPhase, exclusive, encode, upload, busy } = usePhotoUpload(companyId);
  const input = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLButtonElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (failure !== null) alertRef.current?.focus();
  }, [failure]);

  const fail = (error: unknown) => {
    if (changesEntitlement(error)) onEntitlementChange();
    setStatus('');
    setFailure(photoMessage(error));
  };

  /** Sends a prepared photo; a failure keeps it (and its session) for "Try again". */
  async function send(prepared: Prepared) {
    try {
      const result = await upload(itemId, prepared.encoded, prepared.session);
      setPending(null);
      setShown(result.photo);
      setStatus(result.replaced ? PHOTO_MESSAGES.replaced : PHOTO_MESSAGES.added);
    } catch (error) {
      setPending(prepared);
      fail(error);
    }
  }

  async function add(file: File) {
    await exclusive(async () => {
      setFailure(null);
      setPending(null);
      setStatus(PHOTO_MESSAGES.preparing);
      let encoded: EncodedPhoto;
      try {
        encoded = await encode(file);
      } catch (error) {
        fail(error);
        return;
      }
      await send({ encoded, session: newUploadSession() });
    });
  }

  /** The same photo again, with the same session: never a second photo (owner, D-094). */
  async function retry() {
    const prepared = pending;
    if (prepared === null) return;
    await exclusive(async () => {
      setFailure(null);
      await send(prepared);
    });
  }

  function askRemove() {
    setConfirm({
      title: `Remove the photo of “${itemName}”?`,
      body: 'Everyone in your company stops seeing it. You can add another photo later.',
      confirmLabel: 'Remove photo',
      busyLabel: 'Removing…',
      run: async () => {
        await exclusive(async () => {
          setFailure(null);
          setPhase({ kind: 'removing' });
          setStatus(PHOTO_MESSAGES.removing);
          try {
            await removeItemPhoto(companyId, itemId, newRequestId());
            setShown(undefined);
            setStatus(PHOTO_MESSAGES.removed);
          } catch (error) {
            fail(error);
          }
        });
        // The Remove button is gone; the Add button takes focus.
        setTimeout(() => pick.current?.focus());
      },
    });
  }

  const progress = phase.kind === 'uploading' ? phase.percent : null;
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-3">
      <h2 id={`${id}-heading`} className="sr-only">
        Photo
      </h2>
      {shown !== undefined ? (
        <img
          src={shown.url}
          alt={itemName}
          width={shown.width}
          height={shown.height}
          decoding="async"
          className="block h-auto max-h-96 w-full rounded-card border border-border bg-surface-sunken object-contain"
        />
      ) : (
        <div
          data-testid="photo-placeholder"
          className="flex aspect-[4/3] max-h-96 w-full flex-col items-center justify-center gap-2 rounded-card border border-dashed border-border bg-surface-sunken text-fg-muted"
        >
          <Icon icon={ImageIcon} className="size-10" />
          <span>No photo yet</span>
        </div>
      )}
      <p role="status" aria-live="polite" className="text-sm text-fg-muted empty:hidden">
        {busy ? phaseText(phase) : status}
      </p>
      {progress !== null ? (
        <progress
          max={100}
          value={progress}
          aria-label="Photo upload"
          className="h-2 w-full overflow-hidden rounded-full accent-primary"
        />
      ) : null}
      {failure !== null ? (
        <FormAlert ref={alertRef} tone="error">
          {failure}
        </FormAlert>
      ) : null}
      {pending !== null && canChange ? (
        <Button className="sm:w-auto sm:self-start" disabled={busy} onClick={() => void retry()}>
          Try again
        </Button>
      ) : null}
      {canChange ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            ref={input}
            type="file"
            accept="image/*"
            aria-label="Photo file"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Cleared so choosing the same file again still counts as a choice.
              event.target.value = '';
              if (file !== undefined) void add(file);
            }}
          />
          <Button
            ref={pick}
            variant="secondary"
            className="sm:w-auto"
            busy={busy && phase.kind !== 'removing'}
            disabled={busy}
            onClick={() => {
              if (!busy) input.current?.click();
            }}
          >
            {phase.kind === 'idle' || phase.kind === 'removing' ? <Icon icon={ImagePlus} /> : null}
            {shown === undefined ? 'Add photo' : 'Replace photo'}
          </Button>
          {shown !== undefined ? (
            <Button variant="secondary" className="sm:w-auto" disabled={busy} onClick={askRemove}>
              <Icon icon={Trash2} />
              Remove photo
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </section>
  );
}
