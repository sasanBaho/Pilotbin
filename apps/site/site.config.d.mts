// Types for site.config.mjs, so the TypeScript tests can import it.
export declare const ULTRA_MEMBERS: string;
export declare const OPERATOR_INFO: Readonly<{
  operatedBy: string;
  privacyEmail: string;
  mailingAddress: string;
}>;
export declare const TERMS_VERSION: string;
export declare const SENDER: Readonly<{
  name: string;
  email: string;
  region: string;
  mailingAddress: string;
}>;
export declare const PAGE_VALUES: Readonly<
  Record<
    | 'ultraMembers'
    | 'senderName'
    | 'senderEmail'
    | 'senderRegion'
    | 'mailingAddress'
    | 'operatedBy'
    | 'privacyEmail'
    | 'termsVersion',
    string
  >
>;
export declare function fillPage(html: string, values?: Readonly<Record<string, string>>): string;
