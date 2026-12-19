import { NextResponse } from 'next/server';
import { buildContentSecurityPolicy, classifyRoute } from './csp';

/**
 * Security headers that do not vary by route type.
 * The Content-Security-Policy is route-specific and is built by `csp.ts`.
 */
export const SECURITY_HEADERS = {
  // Prevent clickjacking attacks
  'X-Frame-Options': 'DENY',

  // Prevent MIME type sniffing
  'X-Content-Type-Options': 'nosniff',

  // Enable XSS protection in older browsers
  'X-XSS-Protection': '1; mode=block',

  // Enforce HTTPS
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',

  // Control referrer information
  'Referrer-Policy': 'strict-origin-when-cross-origin',

  // Control browser features and APIs
  'Permissions-Policy': [
    'accelerometer=()',
    'ambient-light-sensor=()',
    'autoplay=()',
    'battery=()',
    'camera=()',
    'cross-origin-isolated=()',
    'display-capture=()',
    'document-domain=()',
    'encrypted-media=()',
    'execution-while-not-rendered=()',
    'execution-while-out-of-viewport=()',
    'fullscreen=()',
    'geolocation=()',
    'gyroscope=()',
    'magnetometer=()',
    'microphone=()',
    'midi=()',
    'navigation-override=()',
    'payment=()',
    'picture-in-picture=()',
    'publickey-credentials-get=()',
    'sync-xhr=()',
    'usb=()',
    'vr=()',
    'xr-spatial-tracking=()',
  ].join(', '),
} as const;

/** Whether this build is production. Gates the dev-only `'unsafe-eval'` allowance. */
function isProductionBuild(): boolean {
  return process.env.NODE_ENV === 'production';
}

/**
 * Add security headers to a response.
 *
 * `pathname` selects the CSP for the route type (see `classifyRoute`). When it
 * is omitted the response is treated as an API response, the strictest policy.
 */
export function addSecurityHeaders(
  response: NextResponse,
  pathname: string = '/api',
  isProduction: boolean = isProductionBuild(),
): NextResponse {
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    response.headers.set(key, value);
  });

  response.headers.set(
    'Content-Security-Policy',
    buildContentSecurityPolicy(classifyRoute(pathname), { isProduction }),
  );

  return response;
}
