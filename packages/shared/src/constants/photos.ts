import { COMPANY_ID_PATTERN } from '../schemas/ids';

/**
 * Item photos (D-094). The browser re-encodes every photo to JPEG: the photo at most 1600 px on
 * its long side and a 320 px thumbnail, each at most 2 MB. The server checks the files and
 * strips their metadata; it never decodes them.
 */
export const PHOTO_CONTENT_TYPE = 'image/jpeg';
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_MAX_SIDE = 1600;
export const THUMB_MAX_SIDE = 320;
/** The two files of one upload, under its intent's own folder. */
export const PHOTO_FILES = ['photo.jpg', 'thumb.jpg'] as const;
export type PhotoFile = (typeof PHOTO_FILES)[number];
/** Storage accepts an intent's files until this long after it was created. */
export const UPLOAD_INTENT_TTL_MS = 10 * 60 * 1000;
/** attachItemPhoto accepts an intent until this long after it was created. */
export const UPLOAD_ATTACH_WINDOW_MS = 30 * 60 * 1000;

/**
 * Raw uploads awaiting the server's checks. Top level, so one bucket lifecycle rule
 * (`matchesPrefix: staging/`, 1 day) deletes leftovers for every company (SECURITY §6.1).
 */
export function stagingPhotoPath(companyId: string, intentId: string, file: PhotoFile): string {
  return `staging/${companyId}/${intentId}/${file}`;
}

/** A checked photo, in its own folder per upload so a later one never overwrites it. */
export function itemPhotoPath(
  companyId: string,
  itemId: string,
  intentId: string,
  file: PhotoFile,
): string {
  return `companies/${companyId}/items/${itemId}/photos/${intentId}/${file}`;
}

/** An item's photo folder: one sub-folder per upload (`{intentId}/photo.jpg`, `thumb.jpg`). */
export function itemPhotosFolder(companyId: string, itemId: string): string {
  return `companies/${companyId}/items/${itemId}/photos/`;
}

/**
 * Everything a company has in Storage: its files, its staging uploads and its import files
 * (D-143). Company deletion deletes all three (D-094, D-177); the cloud checks clean up with them.
 * Each prefix ends with a slash, and anything but a company ID is refused (D-177): an empty or
 * partial ID would make a prefix that matches other companies' files.
 */
export function companyStoragePrefixes(
  companyId: string,
): [files: string, staging: string, imports: string] {
  if (!COMPANY_ID_PATTERN.test(companyId)) {
    throw new Error('companyStoragePrefixes: not a company ID');
  }
  return [`companies/${companyId}/`, `staging/${companyId}/`, `importFiles/${companyId}/`];
}
