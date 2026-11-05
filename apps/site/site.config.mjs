// Values the page repeats, in one place (marketing-site.md). scripts/build.mjs puts each into
// src/index.html wherever `{{name}}` appears, and refuses a page with a `{{…}}` left over.

/** The public launch, as the page says it. */
export const LAUNCH = 'January 2027';

/** Ultra's planned member limit (the owner confirms 5 or 9), on the home, pricing and compare-plans lists. */
export const ULTRA_MEMBERS = 'Up to 9';

export const PAGE_VALUES = Object.freeze({ launch: LAUNCH, ultraMembers: ULTRA_MEMBERS });

/** src/index.html with every `{{name}}` filled in; throws on an unknown or leftover name. */
export function fillPage(html, values = PAGE_VALUES) {
  const filled = html.replace(/\{\{(\w+)\}\}/g, (token, name) => {
    if (!(name in values)) throw new Error(`index.html names an unknown value ${token}`);
    return values[name];
  });
  if (filled.includes('{{')) throw new Error('index.html has a {{…}} left over');
  return filled;
}
