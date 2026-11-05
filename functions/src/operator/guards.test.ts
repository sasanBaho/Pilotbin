import { describe, expect, it } from 'vitest';

import { checkTarget, OPERATOR_PROJECTS, Refusal, SITE_FORMS_PROJECTS } from './guards';

describe('checkTarget (D-069)', () => {
  it('only pilotbin-dev in the cloud, for now', () => {
    expect(OPERATOR_PROJECTS).toEqual(['pilotbin-dev']);
    expect(checkTarget('pilotbin-dev', {})).toEqual({ mode: 'cloud', project: 'pilotbin-dev' });
  });

  it.each([
    [undefined, {}, /--project is required/],
    ['', {}, /--project is required/],
    ['pilotbin-prod', {}, /only against pilotbin-dev/],
    ['demo-pilotbin', {}, /only in the emulator/],
    ['pilotbin-dev', { GOOGLE_APPLICATION_CREDENTIALS: '/tmp/key.json' }, /never a key file/],
    ['pilotbin-dev', { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }, /emulator variable/],
    ['pilotbin-dev', { FUNCTIONS_EMULATOR: 'true' }, /emulator variable/],
    ['pilotbin-dev', { GCLOUD_PROJECT: 'pilotbin-prod' }, /different project/],
    ['pilotbin-dev', { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, /not demo-\*/],
    [
      'demo-x',
      { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GOOGLE_APPLICATION_CREDENTIALS: 'k.json' },
      /never a key file/,
    ],
  ] as const)('refuses %j with %j', (project, env, message) => {
    expect(() => checkTarget(project, env)).toThrow(Refusal);
    expect(() => checkTarget(project, env)).toThrow(message);
  });

  it('the emulator only with a demo- project', () => {
    expect(checkTarget('demo-pilotbin', { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' })).toEqual({
      mode: 'emulator',
      project: 'demo-pilotbin',
    });
  });
});

describe('checkTarget for the site-forms script (marketing-site.md §4)', () => {
  it('both projects by name, and nothing else', () => {
    expect(SITE_FORMS_PROJECTS).toEqual(['pilotbin-dev', 'pilotbin-prod']);
    expect(checkTarget('pilotbin-prod', {}, SITE_FORMS_PROJECTS)).toEqual({
      mode: 'cloud',
      project: 'pilotbin-prod',
    });
    for (const project of ['prod', 'default', 'pilotbin-prod-marketing', 'pilotbin-staging']) {
      expect(() => checkTarget(project, {}, SITE_FORMS_PROJECTS)).toThrow(
        /only against pilotbin-dev, pilotbin-prod/,
      );
    }
  });
});
