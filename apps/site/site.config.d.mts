// Types for site.config.mjs, so the TypeScript tests can import it.
export declare const LAUNCH: string;
export declare const ULTRA_MEMBERS: string;
export declare const PAGE_VALUES: Readonly<Record<'launch' | 'ultraMembers', string>>;
export declare function fillPage(html: string, values?: Readonly<Record<string, string>>): string;
