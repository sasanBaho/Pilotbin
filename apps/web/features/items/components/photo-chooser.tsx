'use client';

import { ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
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
 * "Choose a photo" (D-119): the first thing on Add item, a square tile a quarter of the form's
 * width (at least 7rem), with that and nothing else on it. On a phone the picker offers the camera and the library. A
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
        // A quarter of the form's width (owner, 2026-10-28), never under 7rem, so its words fit
        // at the form's font size.
        className="relative flex aspect-square w-1/4 min-w-28 flex-col items-center justify-center gap-1 overflow-hidden rounded-control border border-border-strong bg-surface p-2 text-center text-base leading-tight font-semibold text-fg hover:enabled:bg-surface-sunken disabled:bg-disabled-bg disabled:text-disabled-fg"
      >
        {preview !== null ? (
          <>
            <img src={preview} alt="" className="absolute inset-0 size-full object-cover" />
            <span className="relative mt-auto self-center rounded-full bg-surface px-2 py-1 text-xs shadow-md">
              {CHOOSER_TEXT.change}
            </span>
          </>
        ) : (
          <>
            <Icon icon={ImagePlus} className="size-7 flex-none" />
            {CHOOSER_TEXT.choose}
          </>
        )}
      </button>
      {chosen.state === 'error' ? (
        <p className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {chosen.message}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="text-sm text-fg-muted empty:hidden">
        {preparing ? 'Preparing the photo…' : status}
      </p>
      {chosen.state === 'ready' ? (
        <Button
          variant="link"
          className="sm:w-auto sm:self-start"
          disabled={disabled}
          onClick={onClear}
        >
          {CHOOSER_TEXT.clear}
        </Button>
      ) : null}
    </div>
  );
}
