// The legal operator name is a placeholder until the owner confirms it (D-186). Production must
// never show it: the site's predeploy check (site-build.mjs) and the functions' predeploy step
// (scripts/check-operator-final.mjs) both refuse a `pilotbin-prod` deploy whose built output still
// carries it. Other projects (dev, the emulator) may, so work goes on meanwhile.

/** Must equal OPERATOR_PLACEHOLDER_MARK in packages/shared/src/constants/operator.ts (a test checks). */
export const OPERATOR_PLACEHOLDER_MARK = '[LEGAL OPERATOR NAME';

/** The projects whose deploys must carry the real name. */
export const FINAL_NAME_PROJECTS = ['pilotbin-prod'];

/** Problems with `text` (a built file's contents) for a deploy to `target`; none means go. */
export function operatorPlaceholderProblems(text, target) {
  if (!FINAL_NAME_PROJECTS.includes(target)) return [];
  return text.includes(OPERATOR_PLACEHOLDER_MARK)
    ? [
        `the build still shows the placeholder legal operator name; set OPERATOR_LEGAL_NAME in ` +
          `packages/shared/src/constants/operator.ts and build again (D-186)`,
      ]
    : [];
}
