'use client';

import { Camera } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '../../../components/ui/icons';
import { ErrorIcon } from '../../../components/ui/text-field';
import type { EncodedPhoto } from '../photos/encode-photo';
import type { UploadSession } from '../photos/upload-photo';

/** The photo chosen on Add item (D-094): encoded as soon as it is picked, sent after the save. */
export type ChosenPhoto =
  | { state: 'none' }
  | { state: 'preparing' }
  | { state: 'ready'; encoded: EncodedPhoto; session: UploadSession }
  | { state: 'error'; message: string };

export const CHOOSER_TEXT = {
  choose: 'Choose a photo',
  change: 'Change photo',
  clear: 'Don’t add a photo',
} as const;

/**
 * "Choose a photo" (D-119; D-130): the first thing on Add item, a square tile on the dark item card
 * beside the name, with that and nothing else on it. On a phone the picker offers the camera and the library. A
 * chosen photo fills the tile, which then says "Change photo"; "Don’t add a photo" sits under it.
 * A picture that can't be used says why at once, before anything is saved; it is sent after the
 * item is saved (D-094).
 */
export function PhotoChooser({
  chosen,
  status,
  disabled,
  onPick,
  onClear,
}: {
  chosen: ChosenPhoto;
  /** Upload progress after the save, for the live region. */
  status: string;
  disabled: boolean;
  onPick: (file: File) => void;
  onClear: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const encoded = chosen.state === 'ready' ? chosen.encoded : null;
  useEffect(() => {
    if (encoded === null) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(encoded.thumb);
    setPreview(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [encoded]);
  const preparing = chosen.state === 'preparing';

  return (
    <div className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        accept="image/*"
        aria-label="Photo file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) onPick(file);
        }}
      />
      <button
        type="button"
        data-photo-tile=""
        disabled={disabled || preparing}
        aria-busy={preparing || undefined}
        onClick={() => input.current?.click()}
        // On the dark item card (D-130): 96 px on phones, 132 px on desktop, beside the name.
        className="relative flex size-24 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-card border-[1.5px] border-dashed border-on-hero-muted bg-hero-line p-1.5 text-center text-xs leading-tight font-bold text-on-hero hover:enabled:border-on-hero disabled:opacity-60 lg:size-[132px] lg:text-sm"
      >
        {preview !== null ? (
          <>
            <img src={preview} alt="" className="absolute inset-0 size-full object-cover" />
            <span className="relative mt-auto self-center rounded-full bg-surface px-2 py-1 text-xs text-fg shadow-md">
              {CHOOSER_TEXT.change}
            </span>
          </>
        ) : (
          <>
            <span
              aria-hidden="true"
              className="grid size-10 flex-none place-items-center rounded-full bg-attention text-on-attention"
            >
              <Icon icon={Camera} className="size-5" strokeWidth={2.2} />
            </span>
            {CHOOSER_TEXT.choose}
          </>
        )}
      </button>
      {chosen.state === 'error' ? (
        <p className="flex items-start gap-1 rounded-tile bg-danger-bg px-2.5 py-1.5 text-sm font-medium text-danger-fg">
          <ErrorIcon />
          {chosen.message}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="text-sm text-on-hero-muted empty:hidden">
        {preparing ? 'Preparing the photo…' : status}
      </p>
      {chosen.state === 'ready' ? (
        <button
          type="button"
          className="min-h-11 self-start text-sm font-semibold text-on-hero underline underline-offset-2 disabled:text-on-hero-muted"
          disabled={disabled}
          onClick={onClear}
        >
          {CHOOSER_TEXT.clear}
        </button>
      ) : null}
    </div>
  );
}
