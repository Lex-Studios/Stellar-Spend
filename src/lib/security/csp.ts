/**
 * Content-Security-Policy builder — single source of truth for every route type.
 *
 * Issue #1693: the policy used to be duplicated (headers.ts and next.config.ts)
 * with drifting directives and a blanket `'unsafe-eval'`. Both consumers now call
 * into this module, and each route type gets the narrowest policy it needs:
 *
 *   • `api`      — JSON endpoints. They never render scripts, styles or frames,
 *                  so everything is denied.
 *   • `document` — the two HTML pages served from /api (Swagger UI at /api/docs
 *                  and the GraphQL playground at /api/graphql). They load fixed
 *                  CDN bundles and run a small inline bootstrap script.
 *   • `page`     — the Next.js application shell.
 *
 * Justified exceptions (kept on purpose, see inline comments):
 *   • `'unsafe-inline'` in script-src for `page`/`document`: Next.js hydration and
 *     the API doc bootstrap emit inline scripts that carry no nonce yet. Removing
 *     it requires per-request nonces (tracked separately).
 *   • `'unsafe-eval'` is allowed ONLY in non-production builds, because the Next.js
 *     dev server and React Refresh use eval. It is never emitted in production.
 *   • `connect-src https:`: the app talks to user-configured RPC/anchor endpoints
 *     whose hosts vary per deployment, so they cannot be enumerated statically.
 */

export type CspRouteType = 'page' | 'api' | 'document';

/** API paths that return HTML documents and therefore need the `document` policy. */
const DOCUMENT_API_PATHS: ReadonlySet<string> = new Set(['/api/docs', '/api/graphql']);

/** Hosts for the page shell. Segment was removed: nothing in the app loads it. */
const PAGE_SCRIPT_HOSTS = ['https://cdn.jsdelivr.net', 'https://cdn.sentry.io'] as const;
const PAGE_STYLE_HOSTS = ['https://fonts.googleapis.com'] as const;
const PAGE_FONT_HOSTS = ['https://fonts.gstatic.com'] as const;

/** Hosts for the API documentation pages. */
const DOCUMENT_SCRIPT_HOSTS = ['https://unpkg.com', 'https://cdn.jsdelivr.net'] as const;
const DOCUMENT_STYLE_HOSTS = ['https://unpkg.com', 'https://cdn.jsdelivr.net'] as const;

/**
 * Classify a request path into the route type that determines its CSP.
 * Only `/api` paths are API routes; everything else is an application page.
 */
export function classifyRoute(pathname: string): CspRouteType {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (DOCUMENT_API_PATHS.has(normalized)) return 'document';
  if (normalized === '/api' || normalized.startsWith('/api/')) return 'api';
  return 'page';
}

export interface CspOptions {
  /** True for production builds; gates the `'unsafe-eval'` allowance. */
  isProduction: boolean;
}

/**
 * Build the enforced Content-Security-Policy string for a route type.
 */
export function buildContentSecurityPolicy(routeType: CspRouteType, opts: CspOptions): string {
  switch (routeType) {
    case 'api':
      return [
        "default-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');

    case 'document':
      return [
        "default-src 'none'",
        `script-src 'self' 'unsafe-inline' ${DOCUMENT_SCRIPT_HOSTS.join(' ')}`,
        `style-src 'self' 'unsafe-inline' ${DOCUMENT_STYLE_HOSTS.join(' ')}`,
        "img-src 'self' data: https:",
        "font-src 'self' data: https:",
        "connect-src 'self' https:",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');

    case 'page':
    default: {
      const scriptSrc = ["'self'", "'unsafe-inline'"];
      if (!opts.isProduction) scriptSrc.push("'unsafe-eval'");
      scriptSrc.push(...PAGE_SCRIPT_HOSTS);
      return [
        "default-src 'self'",
        `script-src ${scriptSrc.join(' ')}`,
        `style-src 'self' 'unsafe-inline' ${PAGE_STYLE_HOSTS.join(' ')}`,
        `font-src 'self' data: ${PAGE_FONT_HOSTS.join(' ')}`,
        "img-src 'self' data: blob: https:",
        "connect-src 'self' https: wss: https://sentry.io",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        'upgrade-insecure-requests',
      ].join('; ');
    }
  }
}

/**
 * Report-only variant for pages. Violations are posted to the CSP report
 * endpoint so the enforced policy can be tightened with evidence.
 */
export function buildReportOnlyPolicy(opts: CspOptions): string {
  return [buildContentSecurityPolicy('page', opts), 'report-uri /api/csp-report'].join('; ');
}

/**
 * Headers for application pages, used by next.config.ts. Returned as
 * `{ key, value }` pairs in the shape Next's `headers()` expects.
 */
export function buildPageSecurityHeaders(opts: CspOptions): Array<{ key: string; value: string }> {
  return [
    { key: 'Content-Security-Policy', value: buildContentSecurityPolicy('page', opts) },
    { key: 'Content-Security-Policy-Report-Only', value: buildReportOnlyPolicy(opts) },
  ];
}
