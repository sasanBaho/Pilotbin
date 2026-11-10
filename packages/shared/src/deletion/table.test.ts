import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { COMPANY_PURGE_EXTRA_PHASES, COMPANY_PURGE_PHASES } from '../schemas/deletion';
import { COLLECTION_REGISTRY } from '../schemas/registry';
import { companyStoragePrefixes } from '../constants/photos';
import { DELETION_TABLE } from './table';

const COMPANY = '0123456789abcdef0123456789abcdef';
const paths = COLLECTION_REGISTRY.map((entry) => entry.path);
const underCompany = (path: string) => path.startsWith('companies/{cid}');

describe('the deletion table (D-177): every collection has a decision', () => {
  it('names exactly the registry’s paths, no more', () => {
    expect(Object.keys(DELETION_TABLE).sort()).toEqual([...paths].sort());
  });

  it('purges everything under companies/{cid}, and nothing outside it', () => {
    for (const path of paths) {
      const rule = DELETION_TABLE[path];
      if (underCompany(path)) expect(rule.company, path).toBe('purge');
      else expect(rule.company, path).not.toBe('purge');
    }
  });

  it('the purge phases are the company’s subcollections, each once, plus mirrors, company, storage', () => {
    const subcollections = new Set(
      paths.filter((p) => p.startsWith('companies/{cid}/')).map((p) => p.split('/')[2]),
    );
    const phases = COMPANY_PURGE_PHASES.filter(
      (phase) => !(COMPANY_PURGE_EXTRA_PHASES as readonly string[]).includes(phase),
    );
    expect(new Set(phases).size).toBe(phases.length);
    expect([...phases].sort()).toEqual([...subcollections].sort());
  });

  it('the order the design sets: mirrors first, invites before members, the audit log last of the collections', () => {
    expect(COMPANY_PURGE_PHASES[0]).toBe('mirrors');
    expect(COMPANY_PURGE_PHASES.indexOf('invites')).toBeLessThan(
      COMPANY_PURGE_PHASES.indexOf('members'),
    );
    expect(COMPANY_PURGE_PHASES.slice(-3)).toEqual(['auditLog', 'company', 'storage']);
  });

  it('the membership mirror is the only per-user document a company deletion removes', () => {
    const mirrors = paths.filter((p) => DELETION_TABLE[p].company === 'delete_mirror');
    expect(mirrors).toEqual(['users/{uid}/memberships/{cid}']);
  });

  it('anything personal has an explicit user-deletion decision', () => {
    for (const path of paths) {
      const rule = DELETION_TABLE[path];
      if (rule.kind === 'personal' || rule.kind === 'both') {
        expect(rule.user, path).not.toBe('none');
      }
      expect(rule.why.length, path).toBeGreaterThan(0);
    }
  });

  it('trial claims and the operator log are kept on both deletions (D-057, Q2, Q15)', () => {
    expect(DELETION_TABLE['trialClaims/{claimId}']).toMatchObject({
      company: 'keep',
      user: 'keep',
    });
    expect(DELETION_TABLE['operatorAuditLog/{auditId}']).toMatchObject({
      company: 'keep',
      user: 'keep',
    });
  });
});

describe('the company’s Storage prefixes', () => {
  it('end with a slash and name the company, so no other company’s files match', () => {
    const prefixes = companyStoragePrefixes(COMPANY);
    expect(prefixes).toEqual([
      `companies/${COMPANY}/`,
      `staging/${COMPANY}/`,
      `importFiles/${COMPANY}/`,
    ]);
    const other = `${COMPANY.slice(0, -1)}e`;
    for (const prefix of prefixes) {
      expect(prefix.endsWith('/')).toBe(true);
      expect(`${prefix.replace(COMPANY, other)}x`.startsWith(prefix)).toBe(false);
    }
  });

  it('refuses anything that is not a company ID (an empty or partial ID would match others)', () => {
    for (const bad of ['', 'abc', `${COMPANY}/..`, COMPANY.toUpperCase(), `${COMPANY}0`]) {
      expect(() => companyStoragePrefixes(bad), bad).toThrow();
    }
  });

  it('covers every top-level company folder the Storage rules allow', () => {
    const rules = readFileSync(
      new URL('../../../../firebase/storage.rules', import.meta.url),
      'utf8',
    );
    const folders = [...rules.matchAll(/match \/(\w+)\/\{cid\}\//g)].map((m) => m[1]);
    expect(folders.length).toBeGreaterThan(0);
    const covered = companyStoragePrefixes(COMPANY).map((p) => p.split('/')[0]);
    expect([...new Set(folders)].sort()).toEqual([...covered].sort());
  });
});
