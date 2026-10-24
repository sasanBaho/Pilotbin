import { callableErrorCode, rateLimitedMessage } from '../../../lib/errors/callable-error';
import { MEMBER_MESSAGES } from '../../members/member-errors';
import { PhotoProblem } from './encode-photo';
import { PhotoUploadFailed } from './upload-photo';

/** What the photo controls say (D-094), in plain words. */
export const PHOTO_MESSAGES = {
  unsupported: "This file isn't a picture this browser can open. Choose a JPEG, PNG or WebP photo.",
  heic: "This browser can't open HEIC photos. Choose a JPEG or PNG, or add the photo from Safari on an iPhone.",
  tooLarge: 'This photo is too large to process on this device. Choose a smaller one.',
  uploadFailed: "The photo didn't upload. Check your connection and try again.",
  refused: "The photo couldn't be used. Choose another photo and try again.",
  expired: 'The upload took too long. Try again.',
  archived: 'This item was archived meanwhile, so its photo can’t change. Restore it first.',
  missing: "This item doesn't exist any more.",
  added: 'Photo added.',
  replaced: 'Photo replaced.',
  removed: 'Photo removed.',
  preparing: 'Preparing the photo…',
  saving: 'Saving the photo…',
  removing: 'Removing the photo…',
  uploading: (percent: number) => `Uploading the photo… ${String(percent)}%`,
  /** Add item: the item is saved either way (owner, D-094). */
  itemSavedPhotoFailed: 'Item saved, photo failed, try again.',
} as const;

/** Why a photo could not be added, replaced or removed. */
export function photoMessage(error: unknown): string {
  if (error instanceof PhotoProblem) {
    if (error.kind === 'heic') return PHOTO_MESSAGES.heic;
    if (error.kind === 'too-large') return PHOTO_MESSAGES.tooLarge;
    return PHOTO_MESSAGES.unsupported;
  }
  if (error instanceof PhotoUploadFailed) return PHOTO_MESSAGES.uploadFailed;
  switch (callableErrorCode(error)) {
    case 'PHOTO_INVALID':
      return PHOTO_MESSAGES.refused;
    case 'UPLOAD_EXPIRED':
      return PHOTO_MESSAGES.expired;
    case 'RATE_LIMITED':
      return rateLimitedMessage(error);
    case 'ITEM_ARCHIVED':
      return PHOTO_MESSAGES.archived;
    case 'ENTRY_NOT_FOUND':
      return PHOTO_MESSAGES.missing;
    case 'PERMISSION_DENIED':
      return MEMBER_MESSAGES.denied;
    case 'ENTITLEMENT_READ_ONLY':
      return MEMBER_MESSAGES.readOnly;
    case 'ENTITLEMENT_BLOCKED':
      return MEMBER_MESSAGES.blocked;
    case 'UNAUTHENTICATED':
      return MEMBER_MESSAGES.signIn;
    default:
      return MEMBER_MESSAGES.retry;
  }
}
