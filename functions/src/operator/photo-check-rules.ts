/**
 * How cloud-check-photos (D-094, runbook §15) judges what it sees, pure so the PASS/FAIL rules
 * are tested without the cloud. Statuses are Firebase Storage's REST answers.
 */

/** Refused by Storage: 401 (no or bad credentials, a missing App Check token) or 403 (rules). */
export const isRefused = (status: number): boolean => status === 401 || status === 403;

/**
 * A deleted file's URL no longer serves it. Measured on pilotbin-dev (2026-10-24): production
 * answers 401 at once and from then on; the emulator answers 403; 404 is accepted too. Anything
 * else, 200 above all, means it is still served.
 */
export const isGone = (status: number): boolean =>
  status === 401 || status === 403 || status === 404;

/**
 * What SECURITY §6.4 says a tokened download URL does: it is served to anyone holding it, with
 * no sign-in and no App Check. The check fails if the cloud answers anything else, because the
 * documentation (and the app's reliance on it) would then be wrong.
 */
export const TOKEN_URL_DOCUMENTED_STATUS = 200;

export type AppCheckVerdict = true | 'appcheck-not-enforced' | 'control-refused';

/**
 * One App Check line: the same signed-in request without an App Check token must be refused,
 * and with one (the control) must succeed. The control shows the rules allow the request, so
 * the refusal can only be App Check's.
 */
export function appCheckVerdict(withoutStatus: number, controlStatus: number): AppCheckVerdict {
  if (controlStatus !== 200) return 'control-refused';
  if (!isRefused(withoutStatus)) return 'appcheck-not-enforced';
  return true;
}

/** Whether a stored file still holds an Exif segment (the server should have stripped it). */
export function hasExif(bytes: Uint8Array): boolean {
  return Buffer.from(bytes).toString('latin1').includes('Exif\u0000\u0000');
}

/**
 * The item's photo folder holds exactly its current photo's two files, or nothing when it has
 * no photo. `files` are paths relative to the folder `{intentId}/{file}`.
 */
export function folderMatches(
  photoIntentId: string | undefined,
  files: readonly string[],
): boolean {
  const expected =
    photoIntentId === undefined ? [] : [`${photoIntentId}/photo.jpg`, `${photoIntentId}/thumb.jpg`];
  return JSON.stringify([...files].sort()) === JSON.stringify(expected);
}

export type RaceVerdict = true | 'race-state' | 'orphan-files' | 'staging-left';

/**
 * Two members replaced at once (owner, D-094): one final state, the photo of one of them; exactly
 * its two files in the item's folder; nothing left in either upload's staging folder.
 */
export function raceVerdict(
  photoIntentId: string | undefined,
  racers: readonly string[],
  files: readonly string[],
  stagingLeft: readonly string[],
): RaceVerdict {
  if (photoIntentId === undefined || !racers.includes(photoIntentId)) return 'race-state';
  if (!folderMatches(photoIntentId, files)) return 'orphan-files';
  if (stagingLeft.length > 0) return 'staging-left';
  return true;
}
