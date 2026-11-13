import { ITEM_LINK_PATH, readItemLinkId } from './item-link';

/**
 * What the in-app scanner read (D-179 §9). Only our own label shape counts: an https address (or
 * this page's own origin, for local runs) on one of `origins`, path `/i/`, exactly one well-formed
 * `id`. Anything else, another site's QR, a Wi-Fi code or plain text, is `not_label`: the raw text
 * is never shown, followed or stored.
 */
export type ScannedCode = { kind: 'item'; itemId: string } | { kind: 'not_label' };

export function readScannedCode(raw: string, origins: readonly string[]): ScannedCode {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { kind: 'not_label' };
  }
  if (!origins.includes(url.origin)) return { kind: 'not_label' };
  if (url.pathname !== ITEM_LINK_PATH && url.pathname !== ITEM_LINK_PATH.slice(0, -1)) {
    return { kind: 'not_label' };
  }
  const itemId = readItemLinkId(url.searchParams);
  return itemId === null ? { kind: 'not_label' } : { kind: 'item', itemId };
}

/** Why the camera can't be used, from getUserMedia's error (or its absence). */
export type CameraProblem = 'denied' | 'no_camera' | 'unsupported' | 'failed';

export function cameraProblem(error: unknown): CameraProblem {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'denied';
  }
  if (
    name === 'NotFoundError' ||
    name === 'OverconstrainedError' ||
    name === 'DevicesNotFoundError'
  ) {
    return 'no_camera';
  }
  if (name === 'NotSupportedError' || name === 'TypeError') return 'unsupported';
  return 'failed';
}

/** Whether this browser can open a camera at all: a secure page with getUserMedia. */
export function cameraSupported(
  scope: { isSecureContext?: boolean; navigator?: { mediaDevices?: unknown } } = globalThis,
): boolean {
  const media = scope.navigator?.mediaDevices as { getUserMedia?: unknown } | undefined;
  return scope.isSecureContext === true && typeof media?.getUserMedia === 'function';
}
