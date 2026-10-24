import { describe, expect, it } from 'vitest';

import { MEMBER_MESSAGES } from '../../members/member-errors';
import { PhotoProblem } from './encode-photo';
import { photoMessage, PHOTO_MESSAGES } from './photo-messages';
import { PhotoUploadFailed } from './upload-photo';

/** Every refusal a photo can meet (D-094), in plain words; anything else is "try again". */
const callable = (code: string, details?: object) =>
  Object.assign(new Error(`${code} [400]`), details === undefined ? {} : { details });

describe('photoMessage', () => {
  it.each([
    [new PhotoProblem('unsupported'), PHOTO_MESSAGES.unsupported],
    [new PhotoProblem('heic'), PHOTO_MESSAGES.heic],
    [new PhotoProblem('too-large'), PHOTO_MESSAGES.tooLarge],
    [new PhotoUploadFailed(), PHOTO_MESSAGES.uploadFailed],
    [callable('PHOTO_INVALID'), PHOTO_MESSAGES.refused],
    [callable('UPLOAD_EXPIRED'), PHOTO_MESSAGES.expired],
    [
      callable('RATE_LIMITED', { retryAfterSeconds: 1 }),
      'Too many attempts. Try again in 1 second.',
    ],
    [
      callable('RATE_LIMITED', { retryAfterSeconds: 120 }),
      'Too many attempts. Try again in 2 minutes.',
    ],
    [callable('ITEM_ARCHIVED'), PHOTO_MESSAGES.archived],
    [callable('ENTRY_NOT_FOUND'), PHOTO_MESSAGES.missing],
    [callable('PERMISSION_DENIED'), MEMBER_MESSAGES.denied],
    [callable('ENTITLEMENT_READ_ONLY'), MEMBER_MESSAGES.readOnly],
    [callable('ENTITLEMENT_BLOCKED'), MEMBER_MESSAGES.blocked],
    [callable('UNAUTHENTICATED'), MEMBER_MESSAGES.signIn],
    [callable('INTERNAL'), MEMBER_MESSAGES.retry],
    [new Error('network'), MEMBER_MESSAGES.retry],
  ])('%s', (error, message) => {
    expect(photoMessage(error)).toBe(message);
  });

  it('the add-item failure line is the owner’s words', () => {
    expect(PHOTO_MESSAGES.itemSavedPhotoFailed).toBe('Item saved, photo failed, try again.');
  });
});
