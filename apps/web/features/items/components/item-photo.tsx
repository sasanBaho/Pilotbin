'use client';

import type { AttachItemPhotoResult, CompanyId, ItemDoc } from '@pilotbin/shared';
import { Image as ImageIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { MenuButton } from '../../../components/ui/menu-button';
import { newRequestId } from '../../../lib/ids';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { removeItemPhoto } from '../api/items-client';
import { photoMessage, PHOTO_MESSAGES } from '../photos/photo-messages';
import type { EncodedPhoto } from '../photos/encode-photo';
import { newUploadSession, type UploadSession } from '../photos/upload-photo';
import { phaseText, usePhotoUpload } from '../photos/use-photo-upload';
import { PhotoViewer } from './photo-viewer';

interface Prepared {
  encoded: EncodedPhoto;
  session: UploadSession;
}

type ShownPhoto = AttachItemPhotoResult['photo'] | undefined;

/**
 * The item's photo (D-094) at the top of the item page (D-099): a thumbnail, 88 px square on
 * phones and 120 px on desktop, beside `beside` (the name, SKU and status), or a neutral
 * placeholder. Tapping the thumbnail opens the photo full-size in a viewer (its alt text is the
 * item's name). The photo never takes more room than the thumbnail on the page.
 * - **Photo menu** (a small "Photo" button under the thumbnail), every member who can change it:
 *   **Add photo**, or **Replace photo** and **Remove photo**. Add or Replace takes any picture
 *   the browser can open (on a phone, the camera or the library); it is re-encoded here,
 *   uploaded, then checked by the server. Remove asks first.
 *
 * Progress and results are announced in a live region; a refusal is an alert that takes focus;
 * a failed upload offers Try again with the same photo. Without `canChange` (an archived item, or
 * no write access) there is no menu; the thumbnail still opens the viewer.
 */
export function ItemPhoto({
  companyId,
  itemId,
  itemName,
  photo,
  canChange,
  beside,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  itemId: string;
  itemName: string;
  photo: ItemDoc['photo'];
  canChange: boolean;
  /** The header beside the thumbnail. */
  beside: ReactNode;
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
  const alertRef = useRef<HTMLDivElement>(null);
  const [viewing, setViewing] = useState(false);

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
        // Focus goes back to the Photo button: the confirmation returns it to the button that
        // opened it, which stays on the page.
      },
    });
  }

  const progress = phase.kind === 'uploading' ? phase.percent : null;
  // On the dark item card (D-128): 76 px on phones, 128 px on desktop.
  const box = 'size-[76px] flex-none rounded-card border border-hero-line lg:size-32';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-4 lg:items-center lg:gap-5">
        <div className="flex flex-none flex-col items-center gap-1">
          {shown !== undefined ? (
            <button
              type="button"
              aria-label={`View the photo of ${itemName}`}
              onClick={() => {
                setViewing(true);
              }}
              className={`${box} overflow-hidden bg-surface-sunken`}
            >
              <img
                src={shown.thumbUrl}
                alt=""
                decoding="async"
                className="size-full object-cover"
              />
            </button>
          ) : (
            <div
              data-testid="photo-placeholder"
              className={`${box} flex flex-col items-center justify-center gap-1 border-dashed border-on-hero-muted bg-hero-line p-1 text-center text-xs text-on-hero-muted`}
            >
              <Icon icon={ImageIcon} className="size-6" />
              <span>No photo yet</span>
            </div>
          )}
          {canChange ? (
            <>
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
              <MenuButton
                text="Photo"
                buttonClassName="inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-sm font-bold text-on-hero hover:bg-hero-line disabled:text-on-hero-muted"
                align="start"
                label={`Photo options for ${itemName}`}
                disabled={busy}
                actions={
                  shown === undefined
                    ? [{ label: 'Add photo', onSelect: () => input.current?.click() }]
                    : [
                        { label: 'Replace photo', onSelect: () => input.current?.click() },
                        { label: 'Remove photo', onSelect: askRemove, tone: 'danger' },
                      ]
                }
              />
            </>
          ) : null}
        </div>
        <div className="min-w-0 flex-1">{beside}</div>
      </div>
      <p role="status" aria-live="polite" className="text-sm text-on-hero-muted empty:hidden">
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
      {shown !== undefined ? (
        <PhotoViewer
          photo={shown}
          itemName={itemName}
          open={viewing}
          onClose={() => {
            setViewing(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </div>
  );
}
