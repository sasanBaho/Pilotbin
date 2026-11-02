import { randomUUID } from 'node:crypto';

import type {
  attachItemPhotoInputSchema,
  createUploadIntentInputSchema,
  removeItemPhotoInputSchema,
} from '@pilotbin/shared';
import {
  itemDocSchema,
  itemPhotoPath,
  PHOTO_CONTENT_TYPE,
  PHOTO_MAX_BYTES,
  PHOTO_MAX_SIDE,
  stagingPhotoPath,
  systemClock,
  THUMB_MAX_SIDE,
  UPLOAD_ATTACH_WINDOW_MS,
  UPLOAD_INTENT_TTL_MS,
  uploadIntentDocSchema,
  type AttachItemPhotoResult,
  type Clock,
  type CreateUploadIntentResult,
  type ItemDoc,
  type ItemPhoto,
  type PhotoFile,
  type RemoveItemPhotoResult,
  type PhotoUploadIntentDoc,
} from '@pilotbin/shared';
import * as logger from 'firebase-functions/logger';
import {
  FieldValue,
  Timestamp,
  type DocumentReference,
  type Transaction,
} from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { writeAudit as defaultWriteAudit } from '../../../core/audit';
import { reverifyAccessInTransaction, type CompanyContext } from '../../../core/company-context';
import { deriveRequestDocId } from '../../../core/derived-id';
import { AppError } from '../../../core/errors';
import { consumeCounter, readCounter, readRateLimitsInTransaction } from '../../../core/rate-limit';
import { companyCollection } from '../../../core/repo';
import { CONTENDED_MAX_ATTEMPTS } from '../../../core/transactions';
import { storagePhotoFiles, type PhotoFiles } from '../repo/photo-files';
import { checkJpeg, type JpegProblem } from './jpeg';

/**
 * Item photos (D-094): every active member (manage_item_photos), on an active item, in a
 * company with full access (class `write`). A photo change updates the item's `updatedAt` and
 * `updatedBy`, never its `version` (an open edit form stays valid), and writes one audit entry
 * (`item.photo_added`, `item.photo_replaced` or `item.photo_removed`) with the item only: no
 * file name or URL.
 *
 * Races (owner, D-094): every upload has its own folder (its intent ID), so no two uploads ever
 * write the same file. The transaction decides the item's photo; afterwards, the files of the
 * photo it replaced or removed are deleted, read inside that transaction (`photo.intentId`).
 * Two members replacing at once both commit, one after the other: the second deletes the
 * first's files. A failed attach deletes its own files.
 */
export interface PhotoDeps {
  clock: Clock;
  files: PhotoFiles;
  newToken: () => string;
  writeAudit: typeof defaultWriteAudit;
}

const defaultDeps: PhotoDeps = {
  clock: systemClock,
  files: storagePhotoFiles,
  newToken: randomUUID,
  writeAudit: defaultWriteAudit,
};

const BOTH: readonly PhotoFile[] = ['photo.jpg', 'thumb.jpg'];

const intentRef = (context: CompanyContext, id: string): DocumentReference =>
  companyCollection(context, 'uploadIntents').doc(id);
const itemRef = (context: CompanyContext, id: string): DocumentReference =>
  companyCollection(context, 'items').doc(id);

/** The upload's intent ID: from (company, user, requestId), so a retry finds its intent. */
export function uploadIntentIdFor(context: CompanyContext, requestId: string): string {
  return deriveRequestDocId(context, 'upload', requestId);
}

const photoFiles = (context: CompanyContext, itemId: string, intentId: string) =>
  BOTH.map((file) => itemPhotoPath(context.companyId, itemId, intentId, file));
const stagingFiles = (context: CompanyContext, intentId: string) =>
  BOTH.map((file) => stagingPhotoPath(context.companyId, intentId, file));

async function reverify(tx: Transaction, context: CompanyContext, deps: PhotoDeps) {
  await reverifyAccessInTransaction(tx, context, 'write', deps.clock);
}

async function readItem(tx: Transaction, context: CompanyContext, id: string): Promise<ItemDoc> {
  const snapshot = await tx.get(itemRef(context, id));
  if (!snapshot.exists) throw new AppError('ENTRY_NOT_FOUND');
  const parsed = itemDocSchema.safeParse(snapshot.data());
  if (!parsed.success) throw new AppError('INTERNAL', 'item_unreadable');
  return parsed.data;
}

/** A photo's intent; another kind's (an import's file, D-143) is not one, as an unknown ID. */
function parseIntent(data: unknown): PhotoUploadIntentDoc {
  const parsed = uploadIntentDocSchema.safeParse(data);
  if (!parsed.success) throw new AppError('INTERNAL', 'intent_unreadable');
  if (parsed.data.kind !== 'item_photo') throw new AppError('ENTRY_NOT_FOUND', 'intent_kind');
  return parsed.data;
}

const publicPhoto = (photo: ItemPhoto) => ({
  url: photo.url,
  thumbUrl: photo.thumbUrl,
  width: photo.width,
  height: photo.height,
});

/** Deletes files after a commit. A failure leaves files behind, never a broken item: logged. */
async function cleanUp(
  context: CompanyContext,
  deps: PhotoDeps,
  paths: readonly string[],
  what: 'staging' | 'replaced' | 'removed' | 'failed',
) {
  if (paths.length === 0) return;
  try {
    await deps.files.remove(paths);
  } catch (error) {
    logger.warn('photo files not deleted', {
      companyId: context.companyId,
      what,
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}

// createUploadIntent --------------------------------------------------------------------------

type IntentInput = z.output<typeof createUploadIntentInputSchema>;

/**
 * One bounded upload (two files) for one item. Counted against photoUploadsPerHourPerUser; the
 * same requestId again returns the same intent and counts nothing.
 */
export async function createUploadIntent(
  context: CompanyContext,
  input: IntentInput,
  deps: PhotoDeps = defaultDeps,
): Promise<CreateUploadIntentResult> {
  const intentId = uploadIntentIdFor(context, input.requestId);
  const result = (expiresAt: Timestamp): CreateUploadIntentResult => ({
    intentId,
    photoPath: stagingPhotoPath(context.companyId, intentId, 'photo.jpg'),
    thumbPath: stagingPhotoPath(context.companyId, intentId, 'thumb.jpg'),
    maxBytes: PHOTO_MAX_BYTES,
    contentType: PHOTO_CONTENT_TYPE,
    expiresAt: expiresAt.toMillis(),
  });
  return db().runTransaction(async (tx) => {
    await reverify(tx, context, deps);
    const item = await readItem(tx, context, input.itemId);
    const existing = await tx.get(intentRef(context, intentId));
    if (existing.exists) {
      const intent = parseIntent(existing.data());
      if (intent.itemId !== input.itemId) throw new AppError('INVALID_INPUT');
      return result(intent.expiresAt as Timestamp);
    }
    if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');

    const nowDate = deps.clock.now();
    const max = (await readRateLimitsInTransaction(tx)).photoUploadsPerHourPerUser;
    // Fail closed until the project's config has the limit (seed --set rateLimits, D-094).
    if (max === undefined) throw new AppError('INTERNAL', 'rate_limit_unconfigured');
    const counter = await readCounter(
      tx,
      'photoUploadsPerHourPerUser',
      context.uid,
      nowDate.getTime(),
    );
    consumeCounter(tx, counter, max);

    const expiresAt = Timestamp.fromMillis(nowDate.getTime() + UPLOAD_INTENT_TTL_MS);
    tx.create(
      intentRef(context, intentId),
      uploadIntentDocSchema.parse({
        kind: 'item_photo',
        itemId: input.itemId,
        createdBy: context.uid,
        createdAt: Timestamp.fromDate(nowDate),
        expiresAt,
        maxBytes: PHOTO_MAX_BYTES,
        contentType: PHOTO_CONTENT_TYPE,
        photoToken: deps.newToken(),
        thumbToken: deps.newToken(),
        used: false,
      }),
    );
    return result(expiresAt);
  });
}

// attachItemPhoto -----------------------------------------------------------------------------

type AttachInput = z.output<typeof attachItemPhotoInputSchema>;

/** The checked, stripped files, or the reason they were refused (logged, never returned). */
async function checkedFiles(context: CompanyContext, intentId: string, deps: PhotoDeps) {
  const [photo, thumb] = await Promise.all(
    stagingFiles(context, intentId).map((path) => deps.files.read(path)),
  );
  const problems: Array<JpegProblem | 'missing'> = [];
  const check = (bytes: Uint8Array | null | undefined, maxSide: number) => {
    if (bytes === null || bytes === undefined) {
      problems.push('missing');
      return null;
    }
    const result = checkJpeg(bytes, { maxBytes: PHOTO_MAX_BYTES, maxSide });
    if (!result.ok) {
      problems.push(result.problem);
      return null;
    }
    return result;
  };
  const checkedPhoto = check(photo, PHOTO_MAX_SIDE);
  const checkedThumb = check(thumb, THUMB_MAX_SIDE);
  if (checkedPhoto === null || checkedThumb === null) {
    logger.info('photo refused', { companyId: context.companyId, intentId, problems });
    throw new AppError('PHOTO_INVALID');
  }
  return { photo: checkedPhoto, thumb: checkedThumb };
}

export async function attachItemPhoto(
  context: CompanyContext,
  input: AttachInput,
  deps: PhotoDeps = defaultDeps,
): Promise<AttachItemPhotoResult> {
  const { intentId } = input;
  // A first look, outside the transaction, so the files are checked and stored before it.
  const first = await intentRef(context, intentId).get();
  if (!first.exists) throw new AppError('ENTRY_NOT_FOUND');
  const intent = parseIntent(first.data());
  // Someone else's upload is not found, as if it didn't exist.
  if (intent.createdBy !== context.uid) throw new AppError('ENTRY_NOT_FOUND');

  const retried = async (): Promise<AttachItemPhotoResult> => {
    const snapshot = await itemRef(context, intent.itemId).get();
    const parsed = itemDocSchema.safeParse(snapshot.data());
    const photo = parsed.success ? parsed.data.photo : undefined;
    if (photo?.intentId !== intentId) throw new AppError('UPLOAD_EXPIRED');
    return { applied: false, replaced: false, photo: publicPhoto(photo) };
  };
  if (intent.used) return retried();
  const createdMs = (intent.createdAt as Timestamp).toMillis();
  if (deps.clock.now().getTime() > createdMs + UPLOAD_ATTACH_WINDOW_MS) {
    await cleanUp(context, deps, stagingFiles(context, intentId), 'staging');
    throw new AppError('UPLOAD_EXPIRED');
  }

  let checked: Awaited<ReturnType<typeof checkedFiles>>;
  try {
    checked = await checkedFiles(context, intentId, deps);
  } catch (error) {
    await cleanUp(context, deps, stagingFiles(context, intentId), 'staging');
    throw error;
  }
  const [photoPath, thumbPath] = photoFiles(context, intent.itemId, intentId) as [string, string];
  const { photoToken, thumbToken } = intent;
  await deps.files.save(photoPath, checked.photo.bytes, photoToken);
  await deps.files.save(thumbPath, checked.thumb.bytes, thumbToken);

  type Outcome =
    { kind: 'attached'; previous: ItemPhoto | undefined; photo: ItemPhoto } | { kind: 'used' };
  let outcome: Outcome;
  try {
    outcome = await db().runTransaction(
      async (tx): Promise<Outcome> => {
        await reverify(tx, context, deps);
        const current = parseIntent((await tx.get(intentRef(context, intentId))).data());
        // Attached meanwhile by a parallel retry, which wrote these same files and tokens.
        if (current.used) return { kind: 'used' };
        const item = await readItem(tx, context, intent.itemId);
        if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');

        const now = Timestamp.fromDate(deps.clock.now());
        const next: ItemPhoto = {
          intentId,
          url: deps.files.url(photoPath, photoToken),
          thumbUrl: deps.files.url(thumbPath, thumbToken),
          width: checked.photo.width,
          height: checked.photo.height,
          sizeBytes: checked.photo.bytes.length,
          thumbSizeBytes: checked.thumb.bytes.length,
          uploadedBy: context.uid,
          uploadedAt: now,
        };
        // Never `version`: an open edit form stays valid (owner, D-094).
        tx.update(itemRef(context, intent.itemId), {
          photo: next,
          updatedAt: now,
          updatedBy: context.uid,
        });
        tx.update(intentRef(context, intentId), { used: true, usedAt: now });
        const replacing = item.photo !== undefined;
        deps.writeAudit(tx, context, {
          action: replacing ? 'item.photo_replaced' : 'item.photo_added',
          summary: replacing ? 'Replaced an item photo' : 'Added an item photo',
          targetType: 'item',
          targetId: intent.itemId,
          metadata: { name: item.name },
          requestId: input.requestId,
        });
        return { kind: 'attached', previous: item.photo, photo: next };
      },
      { maxAttempts: CONTENDED_MAX_ATTEMPTS },
    );
  } catch (error) {
    // Delete the files this attach stored, unless a parallel retry of the same intent made
    // them the item's photo.
    const snapshot = await itemRef(context, intent.itemId).get();
    const parsed = itemDocSchema.safeParse(snapshot.data());
    if (!parsed.success || parsed.data.photo?.intentId !== intentId) {
      await cleanUp(context, deps, [photoPath, thumbPath], 'failed');
    }
    await cleanUp(context, deps, stagingFiles(context, intentId), 'staging');
    throw error;
  }
  if (outcome.kind === 'used') return retried();

  const { previous, photo } = outcome;
  await cleanUp(context, deps, stagingFiles(context, intentId), 'staging');
  if (previous !== undefined && previous.intentId !== intentId) {
    await cleanUp(context, deps, photoFiles(context, intent.itemId, previous.intentId), 'replaced');
  }
  return { applied: true, replaced: previous !== undefined, photo: publicPhoto(photo) };
}

// removeItemPhoto -----------------------------------------------------------------------------

type RemoveInput = z.output<typeof removeItemPhotoInputSchema>;

export async function removeItemPhoto(
  context: CompanyContext,
  input: RemoveInput,
  deps: PhotoDeps = defaultDeps,
): Promise<RemoveItemPhotoResult> {
  const removed = await db().runTransaction(
    async (tx) => {
      await reverify(tx, context, deps);
      const item = await readItem(tx, context, input.itemId);
      if (item.status !== 'active') throw new AppError('ITEM_ARCHIVED');
      if (item.photo === undefined) return undefined;
      const now = Timestamp.fromDate(deps.clock.now());
      tx.update(itemRef(context, input.itemId), {
        photo: FieldValue.delete(),
        updatedAt: now,
        updatedBy: context.uid,
      });
      deps.writeAudit(tx, context, {
        action: 'item.photo_removed',
        summary: 'Removed an item photo',
        targetType: 'item',
        targetId: input.itemId,
        metadata: { name: item.name },
        requestId: input.requestId,
      });
      return item.photo;
    },
    { maxAttempts: CONTENDED_MAX_ATTEMPTS },
  );
  if (removed === undefined) return { removed: false };
  await cleanUp(context, deps, photoFiles(context, input.itemId, removed.intentId), 'removed');
  return { removed: true };
}
