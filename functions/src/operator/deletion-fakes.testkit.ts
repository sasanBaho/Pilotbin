import { jobCompanyPath } from '../core/repo';
import { planFence, UNENDED_IMPORT_STATUSES } from './company-purge';
import type { DeletionReader, DeletionStore, Filter } from './delete-company';

/**
 * In-memory fakes of the deletion tools' ports (D-177), shared by delete-company.test.ts and
 * delete-user.test.ts: documents by path, Storage files by name, and every call and write recorded.
 */
export type Docs = Map<string, Record<string, unknown>>;
export interface StoredFile {
  name: string;
  size: number;
}

/** A read-only fake of the reader port over a map of document paths, recording every call. */
export function fakeReader(docs: Docs, files: StoredFile[], calls: string[]): DeletionReader {
  const direct = (col: string) =>
    [...docs.keys()].filter(
      (p) => p.startsWith(`${col}/`) && !p.slice(col.length + 1).includes('/'),
    );
  const matches = (data: Record<string, unknown>, filters: readonly Filter[]) =>
    filters.every((f) =>
      f.op === '==' ? data[f.field] === f.value : (f.value as unknown[]).includes(data[f.field]),
    );
  const nextSegments = (prefix: string) => [
    ...new Set(
      [...docs.keys()]
        .filter((p) => p.startsWith(`${prefix}/`))
        .map((p) => p.slice(prefix.length + 1).split('/')[0] ?? ''),
    ),
  ];
  return {
    exists: (path) => {
      calls.push(`exists ${path}`);
      return Promise.resolve(docs.has(path));
    },
    fields: (path, names) => {
      calls.push(`fields ${path}`);
      const data = docs.get(path);
      return Promise.resolve(
        data === undefined ? undefined : Object.fromEntries(names.map((n) => [n, data[n]])),
      );
    },
    count: (col, filters = []) => {
      calls.push(`count ${col}`);
      return Promise.resolve(direct(col).filter((p) => matches(docs.get(p) ?? {}, filters)).length);
    },
    listDocIds: (col) => {
      calls.push(`listDocIds ${col}`);
      return Promise.resolve(nextSegments(col));
    },
    listCollectionIds: (path) => {
      calls.push(`listCollectionIds ${path}`);
      return Promise.resolve(nextSegments(path));
    },
    members: (cid) => {
      calls.push(`members ${cid}`);
      return Promise.resolve(
        direct(`${jobCompanyPath(cid)}/members`).map((p) => ({
          uid: p.split('/').at(-1) ?? '',
          role: String(docs.get(p)?.['role']),
          status: String(docs.get(p)?.['status']),
        })),
      );
    },
    mirrorScan: (cid) => {
      calls.push(`mirrorScan ${cid}`);
      const users = nextSegments('users');
      return Promise.resolve({
        users: users.length,
        mirrors: users.filter((u) => docs.has(`users/${u}/memberships/${cid}`)).length,
      });
    },
    storage: (prefix) => {
      calls.push(`storage ${prefix}`);
      const found = files.filter((f) => f.name.startsWith(prefix));
      return Promise.resolve({
        files: found.length,
        bytes: found.reduce((sum, f) => sum + f.size, 0),
      });
    },
  };
}

/**
 * The store: the reader plus the fence (planFence over what it reads, then its writes) and the
 * purge's deletes. `failOn` makes one phase throw once (a crash).
 */
export function fakeStore(
  docs: Docs,
  files: StoredFile[],
  calls: string[],
  writes: string[],
  failOn: { phase: string; times: number } = { phase: '', times: 0 },
): DeletionStore {
  const remove = (prefix: string) => {
    let n = 0;
    for (const path of [...docs.keys()]) {
      if (path.startsWith(prefix)) {
        docs.delete(path);
        writes.push(`delete ${path}`);
        n += 1;
      }
    }
    return n;
  };
  const fail = (phase: string) => {
    if (failOn.phase === phase && failOn.times > 0) {
      failOn.times -= 1;
      throw Object.assign(new Error('Deadline exceeded for alice@zebra.example'), { code: 4 });
    }
  };
  const reader = fakeReader(docs, files, calls);
  return {
    ...reader,
    fence: (input) => {
      const cid = input.companyId;
      const company = docs.get(jobCompanyPath(cid));
      const tomb = docs.get(`deletedCompanies/${cid}`);
      const jobs = [...docs.entries()]
        .filter(
          ([path, data]) =>
            path.startsWith(`${jobCompanyPath(cid)}/importJobs/`) &&
            path.split('/').length === 4 &&
            (UNENDED_IMPORT_STATUSES as readonly unknown[]).includes(data['status']),
        )
        .map(([path, data]) => ({
          id: path.split('/')[3] ?? '',
          status: String(data['status']),
          lastMovedMs: Number(data['lastMovedMs'] ?? 0),
        }));
      const createdBy = company?.['createdBy'] as string | undefined;
      const creator = createdBy === undefined ? undefined : docs.get(`users/${createdBy}`);
      const plan = planFence(
        {
          company:
            company === undefined ? undefined : { status: String(company['status']), createdBy },
          tombstone:
            tomb === undefined
              ? undefined
              : { status: String(tomb['status']), phase: String(tomb['phase']) },
          jobs,
          creatorCount: creator?.['companiesCreatedCount'] as number | undefined,
        },
        input.nowMs,
      );
      if (plan.kind !== 'fence') return Promise.resolve(plan);
      writes.push('fence');
      docs.set(jobCompanyPath(cid), { ...company, status: 'deletion_pending' });
      for (const id of plan.cancelJobs) {
        const path = `${jobCompanyPath(cid)}/importJobs/${id}`;
        docs.set(path, { ...docs.get(path), status: 'cancelled' });
        writes.push(`cancel ${id}`);
      }
      if (plan.creatorCount !== undefined && createdBy !== undefined) {
        docs.set(`users/${createdBy}`, { ...creator, companiesCreatedCount: plan.creatorCount });
      }
      docs.set(`deletedCompanies/${cid}`, {
        status: 'purging',
        phase: 'mirrors',
        reasonCode: input.reasonCode,
        counts: {},
      });
      const audits = [...docs.keys()].filter((k) => k.startsWith('operatorAuditLog/')).length;
      docs.set(`operatorAuditLog/op${String(audits + 1)}`, {
        action: 'operator.company_deleted',
        companyId: cid,
        operatorEmail: input.operatorEmail,
        reasonCode: input.reasonCode,
        counts: input.counts,
      });
      return Promise.resolve(plan);
    },
    tombstone: (cid) => {
      const tomb = docs.get(`deletedCompanies/${cid}`);
      return Promise.resolve(
        tomb === undefined
          ? undefined
          : { status: String(tomb['status']), phase: String(tomb['phase']) },
      );
    },
    deleteMirrors: async (cid) => {
      fail('mirrors');
      let n = 0;
      for (const uid of await reader.listDocIds(`${jobCompanyPath(cid)}/members`)) {
        n += remove(`users/${uid}/memberships/${cid}`);
      }
      return n;
    },
    deleteSubcollection: (cid, name) => {
      fail(name);
      return Promise.resolve(remove(`${jobCompanyPath(cid)}/${name}/`));
    },
    deleteCompanyDoc: (cid) => {
      fail('company');
      const existed = docs.delete(jobCompanyPath(cid));
      if (existed) writes.push(`delete ${jobCompanyPath(cid)}`);
      return Promise.resolve(existed ? 1 : 0);
    },
    deleteStorage: (prefix) => {
      fail('storage');
      const before = files.length;
      for (let i = files.length - 1; i >= 0; i -= 1) {
        if (files[i]?.name.startsWith(prefix) === true) files.splice(i, 1);
      }
      writes.push(`storage ${prefix}`);
      return Promise.resolve(before - files.length);
    },
    checkpoint: (cid, next) => {
      const tomb = docs.get(`deletedCompanies/${cid}`) ?? {};
      docs.set(`deletedCompanies/${cid}`, {
        ...tomb,
        phase: next.phase,
        counts: { ...(tomb['counts'] as object), ...next.counts },
        ...(next.done ? { status: 'done', finishedAt: next.nowMs } : {}),
      });
      return Promise.resolve();
    },
  };
}
