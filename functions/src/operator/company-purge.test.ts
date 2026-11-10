import { describe, expect, it } from 'vitest';

import {
  BUSY_IMPORT_MS,
  planFence,
  PurgeStopped,
  runPurge,
  type PurgeWriter,
} from './company-purge';

/** The fence's decision and the purge loop (D-177 slice 3, design §5.5). */
const NOW = Date.UTC(2026, 10, 10);
const CID = '0123456789abcdef0123456789abcdef';
const company = { status: 'active', createdBy: 'alice' };

describe('planFence', () => {
  it('fences a company: cancels unended imports, returns the creator’s slot', () => {
    expect(
      planFence(
        {
          company,
          tombstone: undefined,
          jobs: [
            { id: 'j1', status: 'preview_ready', lastMovedMs: NOW },
            { id: 'j2', status: 'paused', lastMovedMs: NOW },
            { id: 'j3', status: 'committing', lastMovedMs: NOW - BUSY_IMPORT_MS },
          ],
          creatorCount: 3,
        },
        NOW,
      ),
    ).toEqual({ kind: 'fence', cancelJobs: ['j1', 'j2', 'j3'], creatorCount: 2 });
  });

  it('refuses a commit that moved within 15 minutes', () => {
    expect(
      planFence(
        {
          company,
          tombstone: undefined,
          jobs: [{ id: 'j1', status: 'committing', lastMovedMs: NOW - BUSY_IMPORT_MS + 1 }],
          creatorCount: 1,
        },
        NOW,
      ),
    ).toEqual({ kind: 'refused', reason: 'import_committing' });
  });

  it('the slot never goes below 0, and is skipped when the creator’s profile is gone', () => {
    const plan = (creatorCount: number | undefined) =>
      planFence({ company, tombstone: undefined, jobs: [], creatorCount }, NOW);
    expect(plan(0)).toMatchObject({ creatorCount: 0 });
    expect(plan(undefined)).toMatchObject({ creatorCount: undefined });
  });

  it('a tombstone wins: resume where it stopped, or already done; no company: refused', () => {
    const base = { company, jobs: [], creatorCount: 1 };
    expect(planFence({ ...base, tombstone: { status: 'purging', phase: 'items' } }, NOW)).toEqual({
      kind: 'resume',
      phase: 'items',
    });
    expect(planFence({ ...base, tombstone: { status: 'done', phase: 'storage' } }, NOW)).toEqual({
      kind: 'already_done',
    });
    expect(planFence({ ...base, company: undefined, tombstone: undefined }, NOW)).toEqual({
      kind: 'refused',
      reason: 'not_found',
    });
  });
});

describe('runPurge', () => {
  function writer(tombstone: { status: string; phase: string } | undefined): {
    w: PurgeWriter;
    deleted: string[];
  } {
    const deleted: string[] = [];
    let tomb = tombstone;
    return {
      deleted,
      w: {
        tombstone: () => Promise.resolve(tomb),
        deleteMirrors: () => {
          deleted.push('mirrors');
          return Promise.resolve(1);
        },
        deleteSubcollection: (_cid, name) => {
          deleted.push(name);
          return Promise.resolve(1);
        },
        deleteCompanyDoc: () => {
          deleted.push('company');
          return Promise.resolve(1);
        },
        deleteStorage: (prefix) => {
          deleted.push(prefix);
          return Promise.resolve(0);
        },
        checkpoint: (_cid, next) => {
          tomb = { status: next.done ? 'done' : 'purging', phase: next.phase };
          return Promise.resolve();
        },
      },
    };
  }

  it('deletes nothing without a purging tombstone (the fence, §7.2)', async () => {
    for (const tomb of [undefined, { status: 'done', phase: 'storage' }]) {
      const { w, deleted } = writer(tomb);
      await expect(
        runPurge(
          w,
          CID,
          () => NOW,
          () => undefined,
        ),
      ).rejects.toBeInstanceOf(PurgeStopped);
      expect(deleted).toEqual([]);
    }
  });

  it('starts at the tombstone’s phase and ends with the three Storage prefixes', async () => {
    const { w, deleted } = writer({ status: 'purging', phase: 'auditLog' });
    await runPurge(
      w,
      CID,
      () => NOW,
      () => undefined,
    );
    expect(deleted).toEqual([
      'auditLog',
      'company',
      `companies/${CID}/`,
      `staging/${CID}/`,
      `importFiles/${CID}/`,
    ]);
  });
});
