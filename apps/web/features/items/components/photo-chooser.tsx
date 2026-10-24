'use client';

import { ImagePlus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icons';
import { ErrorIcon } from '../../../components/ui/text-field';
import type { EncodedPhoto } from '../photos/encode-photo';
import type { UploadSession } from '../photos/upload-photo';
import { Card } from './item-form';

/** The photo chosen on Add item (D-094): encoded as soon as it is picked, sent after the save. */
export type ChosenPhoto =
  | { state: 'none' }
  | { state: 'preparing' }
  | { state: 'ready'; encoded: EncodedPhoto; session: UploadSession }
  | { state: 'error'; message: string };

export const CHOOSER_TEXT = {
  hint: 'Added after the item is saved. Any photo works: it is resized here before it is sent.',
  choose: 'Choose a photo',
  change: 'Change photo',
  clear: 'Don’t add a photo',
  preview: 'The chosen photo',
} as const;

/**
 * "Photo (optional)" on Add item. On a phone the picker offers the camera and the library. A
 * picture that can't be used says why at once, before anything is saved.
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

  return (
    <Card title="Photo (optional)">
      <p className="text-sm text-fg-muted">{CHOOSER_TEXT.hint}</p>
      {preview !== null ? (
        <img
          src={preview}
          alt={CHOOSER_TEXT.preview}
          width={96}
          height={96}
          className="size-24 rounded-control border border-border bg-surface-sunken object-cover"
        />
      ) : null}
      {chosen.state === 'error' ? (
        <p className="flex items-start gap-1 text-sm font-medium text-danger">
          <ErrorIcon />
          {chosen.message}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="text-sm text-fg-muted empty:hidden">
        {chosen.state === 'preparing' ? 'Preparing the photo…' : status}
      </p>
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
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          variant="secondary"
          className="sm:w-auto"
          busy={chosen.state === 'preparing'}
          disabled={disabled}
          onClick={() => input.current?.click()}
        >
          {chosen.state === 'preparing' ? null : <Icon icon={ImagePlus} />}
          {chosen.state === 'ready' ? CHOOSER_TEXT.change : CHOOSER_TEXT.choose}
        </Button>
        {chosen.state === 'ready' ? (
          <Button variant="link" className="sm:w-auto" disabled={disabled} onClick={onClear}>
            {CHOOSER_TEXT.clear}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
