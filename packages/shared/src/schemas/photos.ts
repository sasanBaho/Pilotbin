import { z } from 'zod';

import { PHOTO_CONTENT_TYPE, PHOTO_MAX_BYTES } from '../constants/photos';
import { requestIdSchema, timestampSchema, uidSchema } from './common';
import { companyIdSchema } from './ids';
import { importUploadIntentDocSchema } from './imports';
import { autoIdSchema, itemPhotoPublicSchema } from './inventory';

/**
 * Item photos (D-094): every active member, on an active item, in a company with full access.
 * 1. createUploadIntent: the server records one bounded upload (two files) for one item.
 * 2. The browser uploads both files to the intent's staging folder; Storage rules check them.
 * 3. attachItemPhoto: the server checks and strips the files, stores them in the item's folder
 *    with new download tokens, and sets the item's photo. A later attach or a remove deletes the
 *    files it replaced.
 */

/** An item photo's intent: companies/{cid}/uploadIntents/{intentId} (D-023, D-094). */
export const photoUploadIntentDocSchema = z.strictObject({
  kind: z.literal('item_photo'),
  itemId: autoIdSchema,
  createdBy: uidSchema,
  createdAt: timestampSchema,
  /** Storage accepts the intent's files until then. */
  expiresAt: timestampSchema,
  /** Per file. */
  maxBytes: z.literal(PHOTO_MAX_BYTES),
  contentType: z.literal(PHOTO_CONTENT_TYPE),
  /**
   * The download tokens the stored files will get, chosen when the intent is made: every attach
   * of one intent (a double tap) writes the same files with the same tokens.
   */
  photoToken: z.uuid(),
  thumbToken: z.uuid(),
  used: z.boolean(),
  usedAt: timestampSchema.optional(),
});
export type PhotoUploadIntentDoc = z.infer<typeof photoUploadIntentDocSchema>;

/**
 * companies/{cid}/uploadIntents/{intentId}: server-only; Storage rules read it (D-023). One kind
 * per upload: an item photo, or an import's file (D-143).
 */
export const uploadIntentDocSchema = z.discriminatedUnion('kind', [
  photoUploadIntentDocSchema,
  importUploadIntentDocSchema,
]);
export type UploadIntentDoc = z.infer<typeof uploadIntentDocSchema>;

export const createUploadIntentInputSchema = z.strictObject({
  companyId: companyIdSchema,
  itemId: autoIdSchema,
  kind: z.literal('item_photo'),
  requestId: requestIdSchema,
});
export type CreateUploadIntentInput = z.input<typeof createUploadIntentInputSchema>;

export const createUploadIntentResultSchema = z.strictObject({
  intentId: autoIdSchema,
  photoPath: z.string().max(300),
  thumbPath: z.string().max(300),
  maxBytes: z.number().int(),
  contentType: z.literal(PHOTO_CONTENT_TYPE),
  /** Epoch milliseconds. */
  expiresAt: z.number().int(),
});
export type CreateUploadIntentResult = z.infer<typeof createUploadIntentResultSchema>;

export const attachItemPhotoInputSchema = z.strictObject({
  companyId: companyIdSchema,
  intentId: autoIdSchema,
  requestId: requestIdSchema,
});
export type AttachItemPhotoInput = z.input<typeof attachItemPhotoInputSchema>;

export const attachItemPhotoResultSchema = z.strictObject({
  /** false: this intent was attached before (a retry); nothing changed. */
  applied: z.boolean(),
  /** The item had a photo, which this one replaced. */
  replaced: z.boolean(),
  photo: itemPhotoPublicSchema,
});
export type AttachItemPhotoResult = z.infer<typeof attachItemPhotoResultSchema>;

export const removeItemPhotoInputSchema = z.strictObject({
  companyId: companyIdSchema,
  itemId: autoIdSchema,
  requestId: requestIdSchema,
});
export type RemoveItemPhotoInput = z.input<typeof removeItemPhotoInputSchema>;

export const removeItemPhotoResultSchema = z.strictObject({
  /** false: the item had no photo (already removed); nothing changed. */
  removed: z.boolean(),
});
export type RemoveItemPhotoResult = z.infer<typeof removeItemPhotoResultSchema>;
