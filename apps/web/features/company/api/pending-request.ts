import { requestIdSchema } from '@pilotbin/shared';

import { newRequestId } from '../../../lib/ids';

/**
 * The requestId of the company the user is creating (D-034). It is made on the first submit and
 * reused for every retry of the same name until a success, including after a page reload in the
 * same tab (sessionStorage). The server derives the company ID from (uid, requestId), so a retry
 * after a timeout returns the company that may already exist instead of creating a second one.
 *
 * It is tied to the (normalized) name: if the user submits a different name, that is a different
 * company and gets a new requestId. Otherwise a leftover id from an earlier attempt that did
 * succeed on the server would return that earlier company instead of creating the new one.
 *
 * sessionStorage can be unavailable (private mode, blocked storage); then an in-memory copy keeps
 * retries in this page load idempotent.
 */
const KEY_PREFIX = 'pilotbin.createCompany.pending.';
const memory = new Map<string, string>();

interface Pending {
  requestId: string;
  name: string;
}

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function read(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) storage()?.removeItem(key);
    else storage()?.setItem(key, value);
  } catch {
    // Storage full or blocked: the in-memory copy still covers this page load.
  }
}

function parse(raw: string | null | undefined): Pending | null {
  if (raw === null || raw === undefined) return null;
  try {
    const value = JSON.parse(raw) as Partial<Pending> | null;
    if (typeof value?.name !== 'string' || !requestIdSchema.safeParse(value.requestId).success) {
      return null;
    }
    return { requestId: value.requestId as string, name: value.name };
  } catch {
    return null;
  }
}

/** The pending requestId for this user and company name, created on first use. */
export function pendingRequestId(uid: string, name: string): string {
  const key = KEY_PREFIX + uid;
  const pending = parse(read(key)) ?? parse(memory.get(key));
  if (pending !== null && pending.name === name) {
    memory.set(key, JSON.stringify(pending));
    return pending.requestId;
  }
  const fresh = JSON.stringify({ requestId: newRequestId(), name } satisfies Pending);
  memory.set(key, fresh);
  write(key, fresh);
  return (JSON.parse(fresh) as Pending).requestId;
}

/** Called after a success: the next company gets a new requestId even with the same name. */
export function clearPendingRequestId(uid: string): void {
  const key = KEY_PREFIX + uid;
  memory.delete(key);
  write(key, null);
}
