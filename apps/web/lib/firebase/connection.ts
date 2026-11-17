import { disableNetwork, enableNetwork, type Firestore } from 'firebase/firestore';

/**
 * Keeping Firestore's connection alive on phones (owner, 2026-11-17). On iOS Safari, after the
 * phone locks, the app is switched or the network changes, Firestore's one connection can stay
 * open but dead: the SDK still thinks it is online, so a read waits forever ("Loading items…"
 * until a reload). Restarting the network (disable, then enable) opens a fresh connection; the
 * live listeners re-attach by themselves and queued writes go out.
 */

/** A read with no answer after this long gets a fresh connection, once. */
export const NUDGE_MS = 8_000;
/** …and after this long it fails, so the screen shows its error and "Try again". */
export const GIVE_UP_MS = 20_000;
/** Coming back to the app after at least this long away restarts the connection. */
export const AWAY_MS = 30_000;

export class ReadTimeout extends Error {
  constructor() {
    super('read-timeout');
    this.name = 'ReadTimeout';
  }
}

let restarting: Promise<void> | null = null;

/** Disables then enables the network; one restart at a time. Never leaves it disabled. */
export function restartConnection(db: Firestore): Promise<void> {
  restarting ??= disableNetwork(db)
    .catch(() => undefined)
    .then(() => enableNetwork(db))
    .catch(() => undefined)
    .finally(() => {
      restarting = null;
    });
  return restarting;
}

/**
 * The read's own answer, but with no answer after NUDGE_MS the connection is restarted (a read
 * still waiting is then answered on the new one), and after GIVE_UP_MS it fails with ReadTimeout.
 * `db` is asked for only when a restart is needed.
 */
export function watchedRead<T>(read: Promise<T>, db: () => Firestore): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const nudge = setTimeout(() => {
      void restartConnection(db());
    }, NUDGE_MS);
    const giveUp = setTimeout(() => {
      reject(new ReadTimeout());
    }, GIVE_UP_MS);
    const done = () => {
      clearTimeout(nudge);
      clearTimeout(giveUp);
    };
    read.then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/**
 * Restarts the connection when the page comes back after AWAY_MS hidden, and when the browser
 * says it is online again. Installed once, with the Firestore client, in the browser only.
 */
export function watchConnection(db: Firestore): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  let hiddenAt: number | null = document.visibilityState === 'hidden' ? Date.now() : null;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    if (away >= AWAY_MS) void restartConnection(db);
  });
  window.addEventListener('online', () => {
    void restartConnection(db);
  });
}
