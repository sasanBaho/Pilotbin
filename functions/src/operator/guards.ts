/**
 * Where an operator command may run (D-024, D-069). Checked before any network call.
 * Production joins OPERATOR_PROJECTS only by a deliberate code change (Phase 10).
 */
export const OPERATOR_PROJECTS: readonly string[] = ['pilotbin-dev'];

/**
 * The site-forms script (export-site-forms.mjs, marketing-site.md §4) also runs against
 * production, where the site's forms write: both projects by name, never an alias.
 */
export const SITE_FORMS_PROJECTS: readonly string[] = ['pilotbin-dev', 'pilotbin-prod'];

/**
 * The deletion tools (D-177): dev, and production since slice 6 (D-189, Q13), for a verified
 * request only (RELEASE_RUNBOOK §15). In production, `--apply` first asks for the project's name.
 */
export const DELETION_PROJECTS: readonly string[] = ['pilotbin-dev', 'pilotbin-prod'];

/** Where a destructive `--apply` first asks for the project's name, typed out (D-189). */
export const CONFIRM_BY_NAME_PROJECTS: readonly string[] = ['pilotbin-prod'];

/**
 * In production, a second confirmation before any other: the project's name, typed. True to go
 * on; false when the answer is anything else. Every other target goes on without asking.
 */
export async function confirmProject(
  target: Target,
  prompt: (question: string) => Promise<string>,
): Promise<boolean> {
  if (target.mode !== 'cloud' || !CONFIRM_BY_NAME_PROJECTS.includes(target.project)) return true;
  const typed = await prompt(`This is PRODUCTION. Type "${target.project}" to go on: `);
  return typed.trim() === target.project;
}

/** The closed beta's allowlist (beta-access.mjs, D-169): both projects by name, never an alias. */
export const BETA_ACCESS_PROJECTS: readonly string[] = ['pilotbin-dev', 'pilotbin-prod'];

/** A refusal the command line prints as is; its message names the problem, never a secret. */
export class Refusal extends Error {
  override readonly name = 'Refusal';
}

/** Variables that would point the Admin SDK at an emulator when the target is the cloud. */
const EMULATOR_VARIABLES = [
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FUNCTIONS_EMULATOR',
];

export type Target = { mode: 'cloud'; project: string } | { mode: 'emulator'; project: string };

/**
 * - **Key files:** refused always (SECURITY §11: no downloaded keys; use ADC or impersonation).
 * - **Emulator:** only with FIRESTORE_EMULATOR_HOST and a `demo-` project (the tests).
 * - **Cloud:** only an allowlisted project, with no emulator variable set and no other project
 *   named in GCLOUD_PROJECT / GOOGLE_CLOUD_PROJECT.
 */
export function checkTarget(
  project: string | undefined,
  env: NodeJS.ProcessEnv,
  allowed: readonly string[] = OPERATOR_PROJECTS,
): Target {
  if (project === undefined || project === '') {
    throw new Refusal('--project is required (there is no default project).');
  }
  if (env['GOOGLE_APPLICATION_CREDENTIALS']) {
    throw new Refusal(
      'Refusing: GOOGLE_APPLICATION_CREDENTIALS is set. Use Application Default Credentials (gcloud auth application-default login), never a key file.',
    );
  }
  if (env['FIRESTORE_EMULATOR_HOST']) {
    if (!/^demo-[a-z0-9-]+$/.test(project)) {
      throw new Refusal('Refusing: FIRESTORE_EMULATOR_HOST is set but the project is not demo-*.');
    }
    return { mode: 'emulator', project };
  }
  if (project.startsWith('demo-')) {
    throw new Refusal('Refusing: demo-* projects exist only in the emulator.');
  }
  if (!allowed.includes(project)) {
    throw new Refusal(`Refusing: operator commands run only against ${allowed.join(', ')}.`);
  }
  for (const name of EMULATOR_VARIABLES) {
    if (env[name]) throw new Refusal(`Refusing: ${name} is set; unset it (emulator variable).`);
  }
  for (const name of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) {
    if (env[name] && env[name] !== project) {
      throw new Refusal(`Refusing: ${name} names a different project.`);
    }
  }
  return { mode: 'cloud', project };
}
