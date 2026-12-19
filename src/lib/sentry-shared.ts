/**
 * Shared Sentry configuration base.
 *
 * All three Sentry entry-points (client, server, edge) import and extend these
 * shared options so that common settings — DSN resolution, environment tagging,
 * sample rates, noise filters, and PII scrubbing — are kept in one place.
 *
 * Runtime-specific options (integrations, profiling, replay) are added in each
 * entry-point file on top of this base.
 */

import type { BrowserOptions } from '@sentry/nextjs';

// ---------------------------------------------------------------------------
// Environment helpers
// ---------------------------------------------------------------------------

/**
 * Resolve the Sentry DSN.
 *
 * The client runtime only has access to `NEXT_PUBLIC_*` variables, so we
 * accept both forms and let the caller pass the right one.
 */
export function resolveDsn(publicDsn?: string, serverDsn?: string): string | undefined {
  return publicDsn ?? serverDsn ?? undefined;
}

/**
 * Derive the `environment` tag from available env vars.
 * Prefers the explicit `NEXT_PUBLIC_ENV` / `NODE_ENV` value.
 */
export function resolveEnvironment(): string {
  return (
    (typeof process !== 'undefined' && (process.env.NEXT_PUBLIC_ENV ?? process.env.NODE_ENV)) ||
    'development'
  );
}

/**
 * Derive the release string.
 * Falls back to the npm package version so releases are always tagged.
 */
export function resolveRelease(): string | undefined {
  if (typeof process === 'undefined') return undefined;
  return (
    process.env.NEXT_PUBLIC_SENTRY_RELEASE ??
    process.env.SENTRY_RELEASE ??
    process.env.npm_package_version ??
    undefined
  );
}

/**
 * Read the traces sample rate from env, falling back to the supplied default.
 */
export function resolveTracesSampleRate(fallback = 0.1): number {
  if (typeof process === 'undefined') return fallback;
  const raw = process.env.SENTRY_TRACES_SAMPLE_RATE;
  if (!raw) return fallback;
  const parsed = parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// ---------------------------------------------------------------------------
// Shared `beforeSend` — strip PII / secrets from captured events
// ---------------------------------------------------------------------------

type SentryEvent = Parameters<NonNullable<BrowserOptions['beforeSend']>>[0];
type SentryBreadcrumb = Parameters<NonNullable<BrowserOptions['beforeBreadcrumb']>>[0];
type SentryRequest = NonNullable<SentryEvent['request']>;
type SentryUser = NonNullable<SentryEvent['user']>;

export const SENSITIVE_KEY_PATTERN =
  /(?:auth|token|secret|password|passwd|pwd|private_?key|mnemonic|api[_-]?key|session|cookie|credit_?card|card_?number|cvv|ssn|email|ip_?address|phone|address|geo|username)/i;

const REDACTED = '[Filtered]';

/** True for plain records we can safely deep-copy. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively redact values stored under a sensitive key.
 *
 * Both arrays and nested objects are handled so a payload such as
 * `{ form: { password: 'hunter2' } }` is scrubbed just like a top-level key.
 * A `WeakMap` preserves shared/cyclic references instead of re-scrubbing them.
 */
export function scrubSensitiveData<T>(value: T, seen = new WeakMap<object, unknown>()): T {
  if (Array.isArray(value)) {
    const cached = seen.get(value);
    if (cached !== undefined) return cached as T;
    const result: unknown[] = [];
    seen.set(value, result);
    for (const item of value) result.push(scrubSensitiveData(item, seen));
    return result as T;
  }
  if (isPlainRecord(value)) {
    const cached = seen.get(value);
    if (cached !== undefined) return cached as T;
    const result: Record<string, unknown> = {};
    seen.set(value, result);
    for (const [key, nested] of Object.entries(value)) {
      result[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : scrubSensitiveData(nested, seen);
    }
    return result as T;
  }
  return value;
}

/** Redact sensitive parameters in a URL's query string. */
export function scrubUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const parsed = new URL(url, 'http://sentry.local');
    let changed = false;
    parsed.searchParams.forEach((_, key) => {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        parsed.searchParams.set(key, REDACTED);
        changed = true;
      }
    });
    if (!changed) return url;
    // Keep relative URLs relative — Sentry stores them exactly as observed.
    if (!/^[a-z][a-z\d+.-]*:/i.test(url)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    return parsed.toString();
  } catch {
    // Malformed URLs are passed through; the raw value is not a structured PII field.
    return url;
  }
}

/** Redact sensitive entries in the three shapes Sentry uses for query strings. */
function scrubQueryString(query: SentryRequest['query_string']): SentryRequest['query_string'] {
  if (typeof query === 'string') {
    const params = new URLSearchParams(query);
    params.forEach((_, key) => {
      if (SENSITIVE_KEY_PATTERN.test(key)) params.set(key, REDACTED);
    });
    return params.toString();
  }
  return scrubSensitiveData(query);
}

function scrubRequest(request: SentryRequest): SentryRequest {
  const scrubbed: SentryRequest = { ...request };
  // Assign field-by-field so absent fields stay absent under
  // `exactOptionalPropertyTypes` instead of becoming explicit `undefined`.
  if (request.url !== undefined) {
    const url = scrubUrl(request.url);
    if (url !== undefined) scrubbed.url = url;
  }
  if (request.query_string !== undefined) {
    const query = scrubQueryString(request.query_string);
    if (query !== undefined) scrubbed.query_string = query;
  }
  if (request.data !== undefined) scrubbed.data = scrubSensitiveData(request.data);
  if (request.headers !== undefined) scrubbed.headers = scrubSensitiveData(request.headers);
  if (request.cookies !== undefined) scrubbed.cookies = scrubSensitiveData(request.cookies);
  if (request.env !== undefined) scrubbed.env = scrubSensitiveData(request.env);
  return scrubbed;
}

function scrubUser(user: SentryUser): SentryUser {
  // Justified exception: `id` is a pseudonymous correlation key, not PII, and
  // is intentionally retained so issues can be grouped by affected account.
  return scrubSensitiveData(user);
}

/** Scrub a single breadcrumb's structured data, leaving its human message intact. */
function scrubBreadcrumb(breadcrumb: SentryBreadcrumb): SentryBreadcrumb {
  // Justified exception: `message` is free-form text for debugging and cannot
  // be scrubbed reliably without destroying the breadcrumb's usefulness.
  const scrubbed: SentryBreadcrumb = { ...breadcrumb };
  if (breadcrumb.data !== undefined) scrubbed.data = scrubSensitiveData(breadcrumb.data);
  return scrubbed;
}

/**
 * Scrub known sensitive fields from every structured PII carrier on a captured
 * event before it leaves the runtime.
 */
export function beforeSend(event: SentryEvent): SentryEvent | null {
  const scrubbed: SentryEvent = { ...event };
  if (event.request) scrubbed.request = scrubRequest(event.request);
  if (event.user) scrubbed.user = scrubUser(event.user);
  if (event.contexts) scrubbed.contexts = scrubSensitiveData(event.contexts);
  if (event.extra) scrubbed.extra = scrubSensitiveData(event.extra);
  if (event.tags) scrubbed.tags = scrubSensitiveData(event.tags);
  if (event.breadcrumbs) scrubbed.breadcrumbs = event.breadcrumbs.map(scrubBreadcrumb);
  // Justified exception: `message` and `exception` are developer-supplied error
  // context. Free-text scrubbing would destroy stack traces and root causes.
  return scrubbed;
}

/**
 * Filter and reduce noise from breadcrumbs.
 * Removes low-value breadcrumbs that clutter error context, then scrubs data.
 */
export function beforeBreadcrumb(breadcrumb: SentryBreadcrumb): SentryBreadcrumb | null {
  // Ignore common low-value console breadcrumbs
  if (breadcrumb.category === 'console' && breadcrumb.level === 'debug') {
    return null;
  }

  // Ignore navigation breadcrumbs to self (no-op navigations)
  if (breadcrumb.category === 'navigation') {
    const current = typeof window !== 'undefined' ? window.location.href : undefined;
    if (breadcrumb.data?.to === current) {
      return null;
    }
  }

  return scrubBreadcrumb(breadcrumb);
}

// ---------------------------------------------------------------------------
// Shared ignore-list — filter common noise that is not actionable
// ---------------------------------------------------------------------------

export const SHARED_IGNORE_ERRORS: Array<string | RegExp> = [
  // Browser quirks
  'ResizeObserver loop limit exceeded',
  'ResizeObserver loop completed with undelivered notifications.',
  // Unhandled promise rejections that are not real errors
  'Non-Error promise rejection captured',
  // Network issues outside our control
  /^Network Error$/,
  /^Request aborted$/,
  // Extension / third-party noise
  /^ChunkLoadError/,
];

// ---------------------------------------------------------------------------
// Base Sentry options shared by all three runtimes
// ---------------------------------------------------------------------------

/**
 * Common Sentry `init` options.
 *
 * Each entry-point should spread this object into its own `Sentry.init({...})`
 * call and then add runtime-specific fields (integrations, etc.).
 *
 * @example
 * ```ts
 * import { sharedSentryOptions } from '@/lib/sentry-shared';
 * Sentry.init({
 *   ...sharedSentryOptions,
 *   integrations: [...],
 * });
 * ```
 */
export const sharedSentryOptions = {
  dsn: resolveDsn(
    typeof process !== 'undefined' ? process.env.NEXT_PUBLIC_SENTRY_DSN : undefined,
    typeof process !== 'undefined' ? process.env.SENTRY_DSN : undefined,
  ),
  environment: resolveEnvironment(),
  release: resolveRelease(),
  tracesSampleRate: resolveTracesSampleRate(
    typeof process !== 'undefined' && process.env.NODE_ENV === 'production' ? 0.1 : 1.0,
  ),
  // Never let the SDK attach default PII (IP/user identifiers) implicitly;
  // everything we do keep is scrubbed explicitly in `beforeSend` above.
  sendDefaultPii: false,
  ignoreErrors: SHARED_IGNORE_ERRORS,
  beforeSend,
  beforeBreadcrumb,
  debug: false,
} as const satisfies BrowserOptions;
