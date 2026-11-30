import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';

import { PROJECT_ID } from './emulators';

/** The bucket the functions and the tests write to (`<project>.appspot.com`, as in the cloud). */
export const TEST_BUCKET = `${PROJECT_ID}.appspot.com`;

/**
 * Empties the test bucket, every folder included. `RulesTestEnvironment.clearStorage()` cleared
 * nothing here: it lists the client SDK's default bucket (`<project>`, without `.appspot.com`),
 * not the one the app writes to, and only that bucket's top level. A file one test file left
 * stayed for the next in the same emulator run (D-214's regrouping put an export's import upload
 * in delete-company's counts).
 */
export async function clearAllStorage(env: RulesTestEnvironment): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    type Ref = ReturnType<ReturnType<typeof context.storage>['ref']>;
    const walk = async (ref: Ref): Promise<void> => {
      const { items, prefixes } = await ref.listAll();
      await Promise.all(items.map((item) => item.delete()));
      for (const prefix of prefixes) await walk(prefix);
    };
    await walk(context.storage(`gs://${TEST_BUCKET}`).ref());
  });
}
