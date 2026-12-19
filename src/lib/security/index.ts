/**
 * Public barrel for the security module. Import from `@/lib/security`, not from
 * deep paths (enforced by the `no-restricted-imports` rule in eslint.config.js).
 *
 * Edge-runtime code (middleware.ts) imports `./headers` and `./csp` directly and
 * must not pull in `field-encryption`, which depends on Node's `crypto`.
 */
export * from './csp';
export * from './headers';
export * from './field-encryption';
