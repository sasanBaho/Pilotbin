// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const FIREBASE_SERVER_SDKS = [
  'firebase-admin',
  'firebase-admin/*',
  'firebase-functions',
  'firebase-functions/*',
];
const FIREBASE_CLIENT_SDKS = ['firebase', 'firebase/*', '@firebase/*'];

/** Import boundaries from AI_DEVELOPMENT_GUIDE §3 ("Hard boundaries"). */
function banImports(patterns, message) {
  return {
    'no-restricted-imports': ['error', { patterns: [{ group: patterns, message }] }],
  };
}

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      'functions/lib/**',
      'tests/probe-functions/lib/**',
      'scripts/operator/dist/**',
      'apps/web/.next/**',
      'apps/web/out/**',
      'apps/site/dist/**',
      'apps/web/next-env.d.ts',
      // Declaration-only file for the tests (scripts have no tsconfig); its .mjs is linted.
      'scripts/**/*.d.mts',
      '**/coverage/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['eslint.config.mjs'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 10,
        },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['packages/shared/**/*.ts'],
    rules: banImports(
      [...FIREBASE_SERVER_SDKS, ...FIREBASE_CLIENT_SDKS],
      'packages/shared must stay pure: no Firebase SDKs.',
    ),
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    rules: banImports(
      FIREBASE_SERVER_SDKS,
      'apps/web must never import server-only Firebase SDKs (D-003).',
    ),
  },
  {
    // The marketing site (docs/design/marketing-site.md §2): a browser page, client SDKs only.
    files: ['apps/site/src/**/*.ts'],
    languageOptions: { globals: { ...globals.browser } },
    rules: banImports(FIREBASE_SERVER_SDKS, 'apps/site is a browser page: no server SDKs.'),
  },
  {
    // Company URLs are built and parsed only in lib/routes (D-042), so the shape can change in
    // one place. Tests are exempt: they assert the concrete shape.
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/lib/routes/**', 'apps/web/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^\\/c(\\/|\\?|$)/]',
          message: 'Build company URLs with companyHref() from lib/routes (D-042).',
        },
        {
          selector: 'TemplateElement[value.raw=/^\\/c(\\/|\\?|$)/]',
          message: 'Build company URLs with companyHref() from lib/routes (D-042).',
        },
      ],
    },
  },
  {
    // crypto.randomUUID is missing outside secure contexts (the dev server on a phone over the
    // LAN): request IDs come from newRequestId() in lib/ids.ts, which falls back without it.
    files: ['apps/web/**/*.{ts,tsx}'],
    ignores: ['apps/web/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'crypto',
          property: 'randomUUID',
          message: 'Use newRequestId() from lib/ids: randomUUID is missing over plain HTTP.',
        },
      ],
    },
  },
  {
    // Tenant paths are built only from a verified CompanyContext (SECURITY §3.2, D-047): the
    // membership lookup in company-context.ts and the repository helpers in repo.ts.
    files: ['functions/src/**/*.ts'],
    ignores: [
      'functions/src/core/company-context.ts',
      'functions/src/core/repo.ts',
      'functions/src/**/*.test.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^companies(\\/|$)/]',
          message: 'Reach tenant data only through core/repo.ts with a CompanyContext (D-047).',
        },
        {
          selector: 'TemplateElement[value.raw=/^companies(\\/|$)/]',
          message: 'Reach tenant data only through core/repo.ts with a CompanyContext (D-047).',
        },
      ],
    },
  },
  {
    // The job-only repository helpers (D-069) reach a company without a CompanyContext, so only
    // the scheduled sweep, the operator scripts and the job audit writer may import them. This
    // block repeats the tenant-path selectors because it replaces the rule for these files.
    files: ['functions/src/**/*.ts'],
    ignores: [
      'functions/src/core/company-context.ts',
      'functions/src/core/repo.ts',
      'functions/src/core/audit.ts',
      'functions/src/features/trials/**',
      'functions/src/features/integrity/**',
      // D-178: the Stripe webhook reaches a company through stripeCustomers, never a request.
      'functions/src/features/billing/repo/billing-refs.ts',
      // D-180: the email dispatcher reaches a company from a collection-group result.
      'functions/src/features/notifications/repo/notification-refs.ts',
      'functions/src/operator/**',
      'functions/src/**/*.test.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^companies(\\/|$)/]',
          message: 'Reach tenant data only through core/repo.ts with a CompanyContext (D-047).',
        },
        {
          selector: 'TemplateElement[value.raw=/^companies(\\/|$)/]',
          message: 'Reach tenant data only through core/repo.ts with a CompanyContext (D-047).',
        },
        {
          selector: 'ImportSpecifier[imported.name=/^jobCompany/]',
          message:
            'Job-only helpers: only features/trials, features/integrity and operator may use them (D-069, D-092).',
        },
        {
          selector: "Literal[value='stockMovements']",
          message:
            'Stock movements are immutable: reach them only through features/items/repo/movement-repo.ts (D-008, D-075).',
        },
      ],
    },
  },
  {
    // The one module that creates and reads stock movements (D-075): the same tenant-path rules,
    // without the stockMovements restriction.
    files: ['functions/src/features/items/repo/movement-repo.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^companies(\\/|$)/]',
          message: 'Reach tenant data only through core/repo.ts with a CompanyContext (D-047).',
        },
        {
          selector: 'TemplateElement[value.raw=/^companies(\\/|$)/]',
          message: 'Reach tenant data only through core/repo.ts with a CompanyContext (D-047).',
        },
        {
          selector: 'ImportSpecifier[imported.name=/^jobCompany/]',
          message:
            'Job-only helpers: only features/trials, features/integrity and operator may use them (D-069, D-092).',
        },
      ],
    },
  },
  {
    // Production code defines callables only with defineCallable (the production manifest), and
    // never reaches the test probe (D-032).
    files: ['functions/src/**/*.ts'],
    ignores: ['functions/src/testing/**', 'functions/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)core/callable$|^\\./callable$',
              importNames: ['createCallableDefiner'],
              message: 'Use defineCallable; only the test probe binds its own manifest (D-032).',
            },
            {
              regex: '(^|/)testing(/|$)',
              message: 'Production code must never import the test probe (D-032).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForNewCompany'],
              message: 'Only createCompany may mint a founder context (D-048).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForInvitee'],
              message: 'Only acceptInvite may mint an invitee context (D-067).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForImportCommitter'],
              message: 'Only the import commit may act as its committer (D-153).',
            },
          ],
        },
      ],
    },
  },
  {
    // createCompany mints the founder's context for the company it creates (D-048).
    files: ['functions/src/features/company/**/*.ts'],
    ignores: ['functions/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)core/callable$',
              importNames: ['createCallableDefiner'],
              message: 'Use defineCallable; only the test probe binds its own manifest (D-032).',
            },
            {
              regex: '(^|/)testing(/|$)',
              message: 'Production code must never import the test probe (D-032).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForInvitee'],
              message: 'Only acceptInvite may mint an invitee context (D-067).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForImportCommitter'],
              message: 'Only the import commit may act as its committer (D-153).',
            },
          ],
        },
      ],
    },
  },
  {
    // acceptInvite mints the invitee's context once the token and email matched (D-067).
    files: ['functions/src/features/members/service/accept-invite.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)core/callable$',
              importNames: ['createCallableDefiner'],
              message: 'Use defineCallable; only the test probe binds its own manifest (D-032).',
            },
            {
              regex: '(^|/)testing(/|$)',
              message: 'Production code must never import the test probe (D-032).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForNewCompany'],
              message: 'Only createCompany may mint a founder context (D-048).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForImportCommitter'],
              message: 'Only the import commit may act as its committer (D-153).',
            },
          ],
        },
      ],
    },
  },
  {
    // The import commit acts as its committer in the chunk task, which has no caller (D-153).
    files: ['functions/src/features/imports/service/commit.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)core/callable$',
              importNames: ['createCallableDefiner'],
              message: 'Use defineCallable; only the test probe binds its own manifest (D-032).',
            },
            {
              regex: '(^|/)testing(/|$)',
              message: 'Production code must never import the test probe (D-032).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForNewCompany'],
              message: 'Only createCompany may mint a founder context (D-048).',
            },
            {
              regex: '(^|/)core/company-context$',
              importNames: ['contextForInvitee'],
              message: 'Only acceptInvite may mint an invitee context (D-067).',
            },
          ],
        },
      ],
    },
  },
  prettier,
);
