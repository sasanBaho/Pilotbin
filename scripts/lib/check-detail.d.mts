// Types for check-detail.mjs, so the TypeScript tests can import it.
export declare const ERROR_CODES: readonly string[];
export declare const COUNT_NAMES: readonly string[];
export declare const FIXED_LABELS: readonly string[];
export declare const UNLISTED: readonly string[];
export declare const EXCEPTION_STEPS: readonly string[];
export declare const EXCEPTION_KINDS: readonly string[];
export declare const AUTH_SERVER_REASONS: readonly string[];
export declare const EXCEPTION_FIXES: Readonly<Record<string, string>>;
export declare function stepOf(key: unknown): string;
export declare function errorKind(error: unknown): string;
export declare function exceptionDetail(step: unknown, error: unknown): string;
export declare function codeDetail(code: unknown): string;
export declare function countDetail(name: unknown, value: unknown): string;
export declare function fixedDetail(label: unknown): string;
export declare function responseDetail(res: unknown): string;
export declare function isAllowedDetail(detail: unknown): boolean;
export declare function failLine(
  check: string,
  detail: unknown,
  fixes?: Readonly<Record<string, string>>,
): string;
