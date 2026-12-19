import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const require = createRequire(import.meta.url);

const tsParser = require('@typescript-eslint/parser');
const tsPlugin = require('@typescript-eslint/eslint-plugin');
const reactHooksPlugin = require('eslint-plugin-react-hooks');
const reactPlugin = require('eslint-plugin-react');
const nextPlugin = require('@next/eslint-plugin-next');
const importPlugin = require('eslint-plugin-import');

// ---------------------------------------------------------------------------
// Module boundary helpers
//
// Rule: app/, components/, and hooks/ must only import lib modules via their
// public barrel (e.g. `@/lib/polling`, not `@/lib/polling/backoff`).
// Contracts/ internals must never be imported from TypeScript source.
// ---------------------------------------------------------------------------

/**
 * Builds a `no-restricted-imports` patterns entry that forbids deep imports
 * into a given lib module (anything beyond the barrel index).
 *
 * Allowed : import { x } from '@/lib/polling'
 * Forbidden: import { x } from '@/lib/polling/backoff'
 */
function deepLibPattern(module) {
  return {
    group: [`@/lib/${module}/**`],
    message: `Import from '@/lib/${module}' barrel instead of a deep path. See docs/code-organization.md.`,
  };
}

/** All lib modules that have an enforced public barrel. */
const BOUNDARY_MODULES = [
  'api-keys',
  'api-versioning',
  'cache',
  'clients',
  'db',
  'di',
  'events',
  'feature-flags',
  'geo',
  'graphql',
  'ledger',
  'middleware',
  'notifications',
  'offramp',
  'onramp',
  'payroll',
  'polling',
  'refund',
  'repositories',
  'security',
  'services',
  'stellar',
  'validators',
  'wallets',
  'webhook',
];

const BOUNDARY_PATTERNS = [
  // Deep lib module imports
  ...BOUNDARY_MODULES.map(deepLibPattern),

  // features/wallet internals — import from the barrel '@/features/wallet' instead of
  // reaching into sub-paths such as '@/features/wallet/components/WalletModal'.
  {
    group: ['@/features/wallet/**'],
    message:
      "Import from '@/features/wallet' barrel instead of a deep path. See src/features/wallet/index.ts.",
  },

  // Deep @shared/* imports bypass the barrel — use @stellar-spend/shared instead
  {
    group: ['@shared/**'],
    message:
      "Import from '@stellar-spend/shared' instead of '@shared/*' deep paths. The barrel re-exports all shared types.",
  },

  // Contract internals must never be imported from TypeScript
  {
    group: ['**/contracts/**'],
    message: 'Do not import Rust contract internals from TypeScript. Use generated bindings only.',
  },
];

export default [
  {
    ignores: ['.next/**', 'node_modules/**', 'public/sw.js'],
  },
  // Type-aware rules (e.g. @typescript-eslint/no-floating-promises) need type
  // information. Without it ESLint aborts on every linted file. The
  // dedicated tsconfig.eslint.json also covers test files, which the build
  // tsconfig excludes.
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: __dirname,
      },
    },
  },
  {
    files: ['**/*.{js,jsx,ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: {
          jsx: true,
        },
        // Type-aware rules (e.g. no-floating-promises) need a TypeScript
        // project covering every linted file; without it ESLint crashes.
        project: './tsconfig.eslint.json',
        tsconfigRootDir: resolve(__dirname),
      },
    },
    plugins: {
      '@next/next': nextPlugin,
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
      '@typescript-eslint': tsPlugin,
      import: importPlugin,
    },
    settings: {
      react: {
        version: 'detect',
      },
      next: {
        rootDir: resolve(__dirname),
      },
    },
    rules: {
      ...reactPlugin.configs.flat.recommended.rules,
      ...reactPlugin.configs.flat['jsx-runtime'].rules,
      ...reactHooksPlugin.configs['recommended-latest'].rules,
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      'react/no-unknown-property': 'off',
      'react/prop-types': 'off',
      'react/no-unescaped-entities': 'off',
      '@next/next/no-img-element': 'warn',
      '@typescript-eslint/no-explicit-any': 'error',
      // Enforce no unused variables project-wide.
      // Convention: prefix intentionally-unused params/vars with _ to suppress.
      'no-unused-vars': 'off', // disabled in favour of the TS-aware rule below
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          vars: 'all',
          args: 'after-used',
          argsIgnorePattern: '^_',
          caughtErrors: 'all',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      // Escalated to error in src/** below; warn here covers everything else
      // (e2e/, scripts/ .ts files, root config files, etc.) so accidental
      // console leaks are still surfaced outside the strict application layer.
      'no-console': ['error', { allow: ['warn', 'error'] }],

      // ── Naming conventions (#1539) ───────────────────────────────────────────
      // Enforce camelCase for variables and functions; PascalCase for classes;
      // UPPER_CASE for constants. This matches the conventions documented in
      // CONTRIBUTING.md § Naming.
      '@typescript-eslint/naming-convention': [
        'warn',
        { selector: 'variable', format: ['camelCase', 'UPPER_CASE', 'PascalCase'] },
        { selector: 'function', format: ['camelCase', 'PascalCase'] },
        { selector: 'typeLike', format: ['PascalCase'] },
      ],
      // no-floating-promises is a typed rule. It is enabled only for application
      // source that has type information (see the typed-lint block below), so
      // other files do not crash ESLint with "requires type information".
      // Empty catch blocks swallow errors with no trace.
      // At minimum log the caught error or rethrow it.
      // Prefix the catch parameter with _ to suppress when intentional:
      //   catch (_e) { /* intentionally ignored */ }
      'no-empty': ['error', { allowEmptyCatch: false }],

      // ── Import ordering (#1685) ─────────────────────────────────────────────
      // Groups: node builtins, external packages, internal aliases (@/…),
      // then relative imports. Keeps diffs small and makes dependencies scannable.
      'import/order': [
        'error',
        {
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index'], 'type'],
          pathGroups: [
            { pattern: '@/**', group: 'internal', position: 'before' },
            { pattern: '@stellar-spend/**', group: 'internal', position: 'before' },
          ],
          pathGroupsExcludedImportTypes: ['builtin'],
          'newlines-between': 'ignore',
        },
      ],

      // ── Function complexity & length rules (#1537) ──────────────────────────
      // These rules surface overly complex or long functions that are hard to
      // test and maintain. Set to 'warn' so the --max-warnings 50 budget is not
      // exceeded; refactor flagged functions to bring the count down over time.
      complexity: ['warn', 15],
      'max-lines-per-function': ['warn', { max: 120, skipComments: true, IIFEs: true }],
      'max-depth': ['warn', 4],
      'max-nested-callbacks': ['warn', 3],
      'max-statements': ['warn', 40],

      // ── No-warning-comments / stale TODO rules (#1538) ───────────────────────
      // TODO/FIXME comments must reference a GitHub issue number to be tracked.
      // Commented-out code blocks are prohibited in production source.
      'no-warning-comments': [
        'warn',
        {
          terms: ['todo', 'fixme', 'xxx'],
          location: 'anywhere',
        },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // scripts/** exemption — CLI tools write to stdout/stderr intentionally.
  // console.* is the correct output mechanism for Node.js scripts; there is
  // no structured logger available in that context.
  // ---------------------------------------------------------------------------
  {
    files: ['scripts/**/*.{ts,js,cjs,mjs}'],
    rules: {
      'no-console': 'off',
    },
  },

  // ---------------------------------------------------------------------------
  // Module boundary enforcement
  //
  // Applies to all application source under src/.
  // Each layer may only import from a lib module's public barrel, never from
  // internal sub-paths. This prevents accidental coupling to implementation
  // details and keeps the contract layer fully isolated.
  // ---------------------------------------------------------------------------
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: BOUNDARY_PATTERNS,
        },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // UI must not import server modules (#1695)
  //
  // Components, hooks and contexts run in the browser bundle. Modules that touch
  // the database, the repository layer, Node built-ins (crypto, fs, ...), or
  // Next.js server APIs must never be imported from them. Importing one would
  // pull server code into the client bundle, or fail at runtime. Shared logic
  // that the UI needs belongs in a client-safe module.
  // ---------------------------------------------------------------------------
  {
    files: [
      'src/components/**/*.{ts,tsx}',
      'src/hooks/**/*.{ts,tsx}',
      'src/contexts/**/*.{ts,tsx}',
    ],
    ignores: [
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
      '**/*.stories.{ts,tsx}',
      '**/__tests__/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            'crypto',
            'node:crypto',
            'fs',
            'node:fs',
            'path',
            'node:path',
            'os',
            'node:os',
            'child_process',
            'node:child_process',
            'net',
            'node:net',
            'pg',
            'next/headers',
          ].map((name) => ({
            name,
            message: `'${name}' is a server-only module and cannot be imported from UI code.`,
          })),
          patterns: [
            ...BOUNDARY_PATTERNS,
            {
              group: [
                '@/lib/db',
                '@/lib/db/*',
                '@/lib/repositories',
                '@/lib/repositories/*',
                '@/lib/middleware',
                '@/lib/middleware/*',
                '@/lib/security',
                '@/lib/security/*',
                '@/lib/api-keys/service',
              ],
              message:
                'UI code cannot import server modules (db, repositories, middleware, security, api-keys service). Move the logic behind an API route and call it from the UI.',
            },
          ],
        },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // Cross-package isolation
  //
  // packages/shared must be standalone — it cannot import from root src/ or
  // packages/mobile. packages/mobile must not import from root src/.
  // Shared types and utilities belong in @stellar-spend/shared.
  // ---------------------------------------------------------------------------
  {
    files: ['packages/shared/**/*.{ts,tsx,js,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/*', '../src/**', '../../src/**'],
              message:
                'packages/shared must be standalone. It cannot import from root src/. Move shared logic into this package instead.',
            },
            {
              group: ['@stellar-spend/mobile', '../mobile/**', '../../packages/mobile/**'],
              message: 'packages/shared must be standalone. It cannot import from packages/mobile.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/mobile/**/*.{ts,tsx,js,jsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/*', '../src/**', '../../src/**'],
              message:
                'packages/mobile must not import from root src/. Use @stellar-spend/shared for shared logic.',
            },
          ],
        },
      ],
    },
  },

  // ---------------------------------------------------------------------------
  // Typed linting (#1695-adjacent lint fix)
  //
  // Floating promises (unawaited async calls) hide errors silently. Prefix with
  // `void` to opt out explicitly: `void somePromise()`. This rule needs type
  // information, which only exists for files covered by tsconfig.json. Tests,
  // root config files and packages are excluded, so the rule is not enabled
  // there and it cannot crash those files.
  // ---------------------------------------------------------------------------
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/*.test.{ts,tsx}',
      'src/**/*.spec.{ts,tsx}',
      'src/test/**',
      'src/**/__tests__/**',
    ],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: resolve(__dirname),
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },

  // ---------------------------------------------------------------------------
  // Ban console.log/console.debug in application source (#943).
  // console.warn/console.error remain allowed for genuine error reporting.
  // Test files are exempt since they legitimately spy on/assert console calls.
  // ---------------------------------------------------------------------------
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/__tests__/**', 'src/**/*.test.{ts,tsx}', 'src/**/*.spec.{ts,tsx}'],
    rules: {
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },

  // ---------------------------------------------------------------------------
  // Explicitly enforce no-explicit-any as an error for src/lib (#1355).
  // The rule is already set globally but this block makes the intent explicit
  // for the lib layer: `any` defeats TypeScript's safety guarantees and must
  // not appear in shared library code.  Use `unknown` + type-guards, precise
  // union types, or targeted eslint-disable comments with a justification
  // comment when interacting with untyped third-party APIs.
  // ---------------------------------------------------------------------------
  {
    files: ['src/lib/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },

  // ---------------------------------------------------------------------------
  // Type-aware rules (#1685).
  //
  // Rules that need type information require a TypeScript project. Only the
  // application source covered by tsconfig.json is type-aware; tests, stories
  // outside the project, and tooling files are linted without these rules
  // (previously the whole run crashed on files outside the project).
  // ---------------------------------------------------------------------------
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/**/*.spec.{ts,tsx}', 'src/**/__tests__/**'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: __dirname,
      },
    },
    rules: {
      // Floating promises (unawaited async calls) hide errors silently.
      // Prefix with `void` to explicitly opt out: `void somePromise()`.
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
];
