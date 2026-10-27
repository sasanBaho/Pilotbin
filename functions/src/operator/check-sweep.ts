import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';

import { jobCompaniesNamed, jobCompanyCollection, jobCompanyDoc } from '../core/repo';
import {
  isLeftoverAccount,
  isLeftoverCompany,
  leftoverLines,
  type Leftovers,
} from './check-sweep-rules';

/**
 * Reads the leftovers (read-only): companies by name prefix, then their members' emails; accounts
 * from the Auth user list. Nothing is deleted here.
 */
export async function findLeftovers(db: Firestore, auth: Auth, nowMs: number): Promise<Leftovers> {
  const found: Leftovers = { companies: [], accounts: [] };
  for (const company of await jobCompaniesNamed('Cloud check ', 'Cloud check!')) {
    const { id, name } = company;
    const createdAt = company.createdAt as { toMillis?: () => number } | undefined;
    if (typeof name !== 'string' || typeof createdAt?.toMillis !== 'function') continue;
    const members = await jobCompanyCollection(id, 'members').get();
    const memberEmails = members.docs.map((m) => String(m.get('email') ?? ''));
    if (isLeftoverCompany({ name, createdMs: createdAt.toMillis(), memberEmails }, nowMs)) {
      found.companies.push({ id, name });
    }
  }
  let pageToken: string | undefined;
  do {
    const page = await auth.listUsers(1000, pageToken);
    for (const user of page.users) {
      const createdMs = Date.parse(user.metadata.creationTime);
      if (isLeftoverAccount({ email: user.email, createdMs }, nowMs)) {
        found.accounts.push({ uid: user.uid, email: user.email ?? '' });
      }
    }
    pageToken = page.pageToken;
  } while (pageToken !== undefined);
  return found;
}

/** Deletes them, as the check's own cleanup does: each company whole, each account and its profile. */
export async function deleteLeftovers(db: Firestore, auth: Auth, leftovers: Leftovers) {
  for (const company of leftovers.companies) {
    await db.recursiveDelete(jobCompanyDoc(company.id));
  }
  for (const account of leftovers.accounts) {
    await db.recursiveDelete(db.collection('users').doc(account.uid));
    await auth.deleteUser(account.uid);
  }
}

/**
 * The run's first step (D-113): find the leftovers, then list them (a dry run, by default) or,
 * with `sweep`, delete them and say so. A failure to look is one line with `failure`'s words,
 * and the run goes on: a sweep never stops the check.
 */
export async function sweepOrList(
  db: Firestore,
  auth: Auth,
  nowMs: number,
  sweep: boolean,
  failure: (error: unknown) => string,
): Promise<string[]> {
  try {
    const leftovers = await findLeftovers(db, auth, nowMs);
    if (!sweep) return leftoverLines(leftovers, 'dry-run');
    await deleteLeftovers(db, auth, leftovers);
    return leftoverLines(leftovers, 'deleted');
  } catch (error) {
    return [`leftovers not swept (${failure(error)})`];
  }
}
