import { applicationDefault } from 'firebase-admin/app';

/**
 * A secret read from Secret Manager when it's first needed, not bound to the function at deploy
 * (D-180 §12). Binding (`defineSecret`) makes every deploy of the function fail until the secret
 * exists; Twilio's credentials don't exist until the owner turns texts on, and the email
 * dispatcher must keep deploying meanwhile. The runtime service account needs
 * `roles/secretmanager.secretAccessor` on each secret read this way (an owner step).
 *
 * Returns null when the secret can't be read (none yet, no access, the emulator): the caller then
 * treats texts as unavailable. Values are cached per instance for a few minutes and never logged.
 */
export interface SecretReader {
  read(name: string): Promise<string | null>;
}

const CACHE_MS = 5 * 60 * 1000;
const NAME = /^[A-Z][A-Z0-9_]{1,62}$/;

export function secretManagerReader(
  options: {
    project?: string | undefined;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    token?: () => Promise<string>;
    now?: () => number;
  } = {},
): SecretReader {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const token =
    options.token ?? (async () => (await applicationDefault().getAccessToken()).access_token);
  const project = options.project ?? env['GCLOUD_PROJECT'] ?? env['GCP_PROJECT'];
  const cache = new Map<string, { value: string | null; atMs: number }>();
  return {
    async read(name) {
      if (!NAME.test(name)) throw new Error('secretManagerReader: not a secret name');
      // The emulators never read real secrets.
      if (env['FUNCTIONS_EMULATOR'] === 'true' || project === undefined) return null;
      const hit = cache.get(name);
      if (hit !== undefined && now() - hit.atMs < CACHE_MS) return hit.value;
      let value: string | null = null;
      try {
        const res = await fetchImpl(
          `https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(project)}/secrets/${name}/versions/latest:access`,
          {
            headers: { authorization: `Bearer ${await token()}` },
            signal: AbortSignal.timeout(10_000),
          },
        );
        const body = (await res.json().catch(() => null)) as {
          payload?: { data?: unknown };
        } | null;
        const data = body?.payload?.data;
        if (res.ok && typeof data === 'string') {
          value = Buffer.from(data, 'base64').toString('utf8').trim() || null;
        }
      } catch {
        value = null;
      }
      cache.set(name, { value, atMs: now() });
      return value;
    },
  };
}
