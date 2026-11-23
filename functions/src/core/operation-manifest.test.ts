import { isSwitchableCapability, NEVER_SWITCHABLE } from '@pilotbin/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as callables from '../index';
import { PROBE_MANIFEST } from '../testing/probe-manifest';
import { FUNCTIONS_REGION } from './config';
import { OPERATION_MANIFEST } from './operation-manifest';
import { SCHEDULED_JOBS } from './scheduled-jobs';
import { HTTP_FUNCTIONS } from './http-functions';
import { TASK_FUNCTIONS } from './task-functions';

describe('operation manifest (D-032)', () => {
  it('src/index.ts exports exactly the manifest callables, the scheduled jobs, the task functions and the HTTP functions (D-069, D-153, D-178)', () => {
    expect(Object.keys(callables).sort()).toEqual(
      [
        ...Object.keys(OPERATION_MANIFEST),
        ...Object.keys(SCHEDULED_JOBS),
        ...Object.keys(TASK_FUNCTIONS),
        ...Object.keys(HTTP_FUNCTIONS),
      ].sort(),
    );
  });

  it('sweepTrials runs hourly at :05 UTC, no retries, one instance handling one run (D-069)', () => {
    const endpoint = (
      callables.sweepTrials as unknown as {
        __endpoint: {
          scheduleTrigger?: { schedule?: string; timeZone?: string; retryConfig?: object };
          maxInstances?: number;
          concurrency?: number;
          timeoutSeconds?: number;
        };
      }
    ).__endpoint;
    expect(endpoint.scheduleTrigger?.schedule).toBe('5 * * * *');
    expect(endpoint.scheduleTrigger?.timeZone).toBe('UTC');
    expect(endpoint.scheduleTrigger?.retryConfig).toMatchObject({ retryCount: 0 });
    // One run at a time, as a courtesy; the guarantee is the in-transaction re-check (D-069).
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.concurrency).toBe(1);
    expect(endpoint.timeoutSeconds).toBe(540);
  });

  it('integrityCheck runs at 03:15 and 15:15 Toronto time, no retries, one instance handling one run (D-175)', () => {
    const endpoint = (
      callables.integrityCheck as unknown as {
        __endpoint: {
          scheduleTrigger?: { schedule?: string; timeZone?: string; retryConfig?: object };
          maxInstances?: number;
          concurrency?: number;
          timeoutSeconds?: number;
        };
      }
    ).__endpoint;
    expect(endpoint.scheduleTrigger?.schedule).toBe('15 3,15 * * *');
    expect(endpoint.scheduleTrigger?.timeZone).toBe('America/Toronto');
    expect(endpoint.scheduleTrigger?.retryConfig).toMatchObject({ retryCount: 0 });
    expect(endpoint.maxInstances).toBe(1);
    expect(endpoint.concurrency).toBe(1);
    // Room for the reads and the one-minute second look.
    expect(endpoint.timeoutSeconds).toBe(540);
  });

  it('deploys every exported function as 2nd gen in northamerica-northeast2 (D-011, D-053)', () => {
    expect(FUNCTIONS_REGION).toBe('northamerica-northeast2');
    for (const [name, fn] of Object.entries(callables)) {
      const endpoint = (fn as { __endpoint?: { region?: string[]; platform?: string } }).__endpoint;
      expect(endpoint?.region, name).toEqual([FUNCTIONS_REGION]);
      expect(endpoint?.platform, name).toBe('gcfv2');
    }
  });

  it('shares no names with the test probe, and the production entry exports no probe', () => {
    for (const name of Object.keys(PROBE_MANIFEST)) {
      expect(OPERATION_MANIFEST).not.toHaveProperty(name);
      expect(callables).not.toHaveProperty(name);
    }
  });
});

describe('public callables (marketing-site.md §4)', () => {
  it('are exactly ping, the three site forms (D-203) and the email unsubscribe link (D-180)', () => {
    const open = Object.entries(OPERATION_MANIFEST)
      .filter(([, spec]) => spec.auth === 'public')
      .map(([name]) => name)
      .sort();
    expect(open).toEqual([
      'joinWaitlist',
      'ping',
      'requestBooking',
      'sendContactMessage',
      'unsubscribeEmail',
    ]);
  });
});

describe('entitlement step (D-059)', () => {
  it('refuses to define a non-account callable that is not company-scoped', async () => {
    vi.resetModules();
    vi.doMock('./operation-manifest', () => ({
      OPERATION_MANIFEST: { ping: { operationClass: 'write', auth: 'required' } },
    }));
    const { defineCallable } = await import('./callable');
    const { pingInputSchema } = await import('@pilotbin/shared');
    expect(() =>
      defineCallable({ name: 'ping', input: pingInputSchema, handler: () => null }),
    ).toThrow(/must be company-scoped/);
    vi.doUnmock('./operation-manifest');
  });

  it('every non-account production operation is company-scoped', () => {
    for (const [name, spec] of Object.entries(OPERATION_MANIFEST)) {
      if (spec.operationClass === 'account') continue;
      expect('company' in spec, name).toBe(true);
    }
    expect(OPERATION_MANIFEST.updateCompany).toEqual({
      operationClass: 'write',
      auth: 'required',
      company: { capability: 'manage_settings' },
    });
  });
});

describe('employee switches (D-135)', () => {
  const scopedEntries = () =>
    Object.entries(OPERATION_MANIFEST).flatMap(([name, spec]) =>
      'company' in spec ? [[name, spec.operationClass, spec.company.capability] as const] : [],
    );

  it('no account operation holds a switchable capability (account skips the company read)', () => {
    for (const [name, operationClass, capability] of scopedEntries()) {
      if (operationClass !== 'account') continue;
      expect(isSwitchableCapability(capability), name).toBe(false);
    }
  });

  it('the switchable operations are exactly the agreed ones', () => {
    const switchable = scopedEntries()
      .filter(([, , capability]) => isSwitchableCapability(capability))
      .map(([name, , capability]) => `${name}:${capability}`)
      .sort();
    expect(switchable).toEqual([
      'createCustomField:create_custom_fields',
      'createItem:create_items',
      'receiveItem:receive_items',
      'updateItem:edit_item_details',
    ]);
  });

  it('archive, restore and every never-switchable power stay manager-only', () => {
    for (const [name, , capability] of scopedEntries()) {
      if ((NEVER_SWITCHABLE as readonly string[]).includes(capability)) {
        expect(isSwitchableCapability(capability), name).toBe(false);
      }
    }
    expect(OPERATION_MANIFEST.archiveItem.company.capability).toBe('manage_catalog');
    expect(OPERATION_MANIFEST.restoreItem.company.capability).toBe('manage_catalog');
  });
});

describe('member operations (D-067)', () => {
  it('have the agreed classes, auth and capabilities', () => {
    const scoped = (operationClass: string, capability: string) => ({
      operationClass,
      auth: 'required',
      company: { capability },
    });
    expect({
      inviteMember: OPERATION_MANIFEST.inviteMember,
      revokeInvite: OPERATION_MANIFEST.revokeInvite,
      acceptInvite: OPERATION_MANIFEST.acceptInvite,
      updateMemberRole: OPERATION_MANIFEST.updateMemberRole,
      removeMember: OPERATION_MANIFEST.removeMember,
      leaveCompany: OPERATION_MANIFEST.leaveCompany,
      updateCompanySettings: OPERATION_MANIFEST.updateCompanySettings,
      getEntitlement: OPERATION_MANIFEST.getEntitlement,
    }).toEqual({
      inviteMember: scoped('write', 'manage_members'),
      // Decision 1: they only reduce access, so they run in read-only and blocked companies.
      revokeInvite: scoped('account', 'manage_members'),
      removeMember: scoped('account', 'manage_members'),
      // Not company-scoped: the caller is not a member yet.
      acceptInvite: { operationClass: 'account', auth: 'required' },
      updateMemberRole: scoped('write', 'manage_members'),
      leaveCompany: scoped('account', 'leave_company'),
      updateCompanySettings: scoped('write', 'manage_settings'),
      getEntitlement: scoped('billing', 'view_inventory'),
    });
  });
});

describe('test probe entry point (D-032)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  // The probe runs in the test emulators (demo-pilotbin-test, D-051); any demo- project works.
  it.each(['demo-pilotbin-test', 'demo-pilotbin'])(
    'exports exactly the probe manifest (%s)',
    async (project) => {
      vi.stubEnv('FUNCTIONS_EMULATOR', 'true');
      vi.stubEnv('GCLOUD_PROJECT', project);
      const probe = await import('../testing/probe-entry');
      expect(Object.keys(probe).sort()).toEqual(Object.keys(PROBE_MANIFEST).sort());
    },
  );

  it.each([
    ['in the cloud', { FUNCTIONS_EMULATOR: '', GCLOUD_PROJECT: 'pilotbin-prod' }],
    [
      'in the emulator against a real project',
      { FUNCTIONS_EMULATOR: 'true', GCLOUD_PROJECT: 'pilotbin-dev' },
    ],
    [
      'outside the emulator with a demo project',
      { FUNCTIONS_EMULATOR: '', GCLOUD_PROJECT: 'demo-pilotbin' },
    ],
  ])('refuses to load %s', async (_label, env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await expect(import('../testing/probe-entry')).rejects.toThrow(
      /only runs in the Functions emulator/,
    );
  });
});
