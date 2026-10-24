import type { AttachItemPhotoResult, CompanyId } from '@pilotbin/shared';
import { useCallback, useRef, useState } from 'react';

import { encodePhoto, type EncodedPhoto } from './encode-photo';
import { PHOTO_MESSAGES } from './photo-messages';
import { uploadItemPhoto, type UploadSession } from './upload-photo';

/** Where an upload is, for the progress bar and the live region. */
export type PhotoPhase =
  | { kind: 'idle' }
  | { kind: 'preparing' }
  | { kind: 'uploading'; percent: number }
  | { kind: 'saving' }
  | { kind: 'removing' };

export function phaseText(phase: PhotoPhase): string {
  switch (phase.kind) {
    case 'preparing':
      return PHOTO_MESSAGES.preparing;
    case 'uploading':
      return PHOTO_MESSAGES.uploading(phase.percent);
    case 'saving':
      return PHOTO_MESSAGES.saving;
    case 'removing':
      return PHOTO_MESSAGES.removing;
    default:
      return '';
  }
}

/**
 * One photo action at a time (D-094): a second tap, or a second file picked while one is on its
 * way, is ignored, so a double tap makes one upload.
 */
export function usePhotoUpload(companyId: CompanyId) {
  const [phase, setPhase] = useState<PhotoPhase>({ kind: 'idle' });
  const running = useRef(false);

  /** Runs `action` unless one is running; returns undefined if it was ignored. */
  const exclusive = useCallback(async <T>(action: () => Promise<T>): Promise<T | undefined> => {
    if (running.current) return undefined;
    running.current = true;
    try {
      return await action();
    } finally {
      running.current = false;
      setPhase({ kind: 'idle' });
    }
  }, []);

  const encode = useCallback(async (file: File): Promise<EncodedPhoto> => {
    setPhase({ kind: 'preparing' });
    return encodePhoto(file);
  }, []);

  const upload = useCallback(
    (
      itemId: string,
      encoded: EncodedPhoto,
      session: UploadSession,
    ): Promise<AttachItemPhotoResult> =>
      uploadItemPhoto(companyId, itemId, encoded, session, (stage) => {
        setPhase(
          stage.stage === 'saving'
            ? { kind: 'saving' }
            : { kind: 'uploading', percent: stage.percent },
        );
      }),
    [companyId],
  );

  return { phase, setPhase, exclusive, encode, upload, busy: phase.kind !== 'idle' };
}
