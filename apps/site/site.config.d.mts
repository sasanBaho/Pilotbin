// Types for site.config.mjs, so the TypeScript tests can import it.
export declare const ULTRA_MEMBERS: string;
export declare const PAGE_VALUES: Readonly<Record<'ultraMembers', string>>;
export declare function fillPage(html: string, values?: Readonly<Record<string, string>>): string;
