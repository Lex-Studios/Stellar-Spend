/**
 * Tests for #1693 — security headers and CSP tightening.
 *
 * Covers per-route-type policies: API JSON, the HTML API docs, and app pages.
 */

import { describe, it, expect } from 'vitest';
import { NextResponse } from 'next/server';
import {
  buildContentSecurityPolicy,
  buildPageSecurityHeaders,
  buildReportOnlyPolicy,
  classifyRoute,
  addSecurityHeaders,
  SECURITY_HEADERS,
} from '@/lib/security';

/** Parse a CSP string into a map of directive name -> source list. */
function parseCsp(policy: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const [name, ...sources] = tokens;
    out[name] = sources;
  }
  return out;
}

describe('classifyRoute', () => {
  it('treats JSON API paths as api', () => {
    expect(classifyRoute('/api/transactions')).toBe('api');
    expect(classifyRoute('/api/v1/quotes/123')).toBe('api');
    expect(classifyRoute('/api')).toBe('api');
  });

  it('treats the HTML API docs and GraphQL playground as document', () => {
    expect(classifyRoute('/api/docs')).toBe('document');
    expect(classifyRoute('/api/docs/')).toBe('document');
    expect(classifyRoute('/api/graphql')).toBe('document');
  });

  it('treats everything outside /api as an application page', () => {
    expect(classifyRoute('/')).toBe('page');
    expect(classifyRoute('/dashboard')).toBe('page');
    expect(classifyRoute('/apiary')).toBe('page');
  });
});

describe('buildContentSecurityPolicy per route type', () => {
  it('denies everything for api responses', () => {
    const csp = parseCsp(buildContentSecurityPolicy('api', { isProduction: true }));
    expect(csp['default-src']).toEqual(["'none'"]);
    expect(csp['script-src']).toBeUndefined();
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
  });

  it('allows only the pinned CDN hosts and inline bootstrap for documents', () => {
    const csp = parseCsp(buildContentSecurityPolicy('document', { isProduction: true }));
    expect(csp['default-src']).toEqual(["'none'"]);
    expect(csp['script-src']).toEqual(
      expect.arrayContaining(["'self'", "'unsafe-inline'", 'https://unpkg.com']),
    );
    expect(csp['script-src']).not.toContain("'unsafe-eval'");
    expect(csp['form-action']).toEqual(["'none'"]);
  });

  it('keeps the application page policy with object-src locked down', () => {
    const csp = parseCsp(buildContentSecurityPolicy('page', { isProduction: true }));
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(
      policyHas(
        buildContentSecurityPolicy('page', { isProduction: true }),
        'upgrade-insecure-requests',
      ),
    ).toBe(true);
  });

  it('never emits unsafe-eval in production, for any route type', () => {
    for (const type of ['page', 'api', 'document'] as const) {
      const policy = buildContentSecurityPolicy(type, { isProduction: true });
      expect(policy).not.toContain("'unsafe-eval'");
    }
  });

  it('allows unsafe-eval for page scripts only outside production (dev server / HMR)', () => {
    const dev = parseCsp(buildContentSecurityPolicy('page', { isProduction: false }));
    expect(dev['script-src']).toContain("'unsafe-eval'");
    const prod = parseCsp(buildContentSecurityPolicy('page', { isProduction: true }));
    expect(prod['script-src']).not.toContain("'unsafe-eval'");
  });

  it('no longer lists the unused Segment CDN', () => {
    expect(buildContentSecurityPolicy('page', { isProduction: true })).not.toContain('segment');
  });
});

describe('buildPageSecurityHeaders', () => {
  it('returns an enforced CSP and a report-only CSP that posts to the report endpoint', () => {
    const headers = buildPageSecurityHeaders({ isProduction: true });
    const keys = headers.map((h) => h.key);
    expect(keys).toEqual(['Content-Security-Policy', 'Content-Security-Policy-Report-Only']);
    const reportOnly = headers.find((h) => h.key === 'Content-Security-Policy-Report-Only');
    expect(reportOnly?.value).toContain('report-uri /api/csp-report');
  });

  it('report-only policy is the enforced page policy plus the report uri', () => {
    expect(buildReportOnlyPolicy({ isProduction: true })).toBe(
      `${buildContentSecurityPolicy('page', { isProduction: true })}; report-uri /api/csp-report`,
    );
  });
});

describe('addSecurityHeaders', () => {
  it('sets the api policy by default', () => {
    const res = addSecurityHeaders(NextResponse.next(), undefined, true);
    expect(res.headers.get('Content-Security-Policy')).toBe(
      buildContentSecurityPolicy('api', { isProduction: true }),
    );
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('sets the document policy for the API docs path', () => {
    const res = addSecurityHeaders(NextResponse.next(), '/api/docs', true);
    expect(res.headers.get('Content-Security-Policy')).toBe(
      buildContentSecurityPolicy('document', { isProduction: true }),
    );
  });

  it('applies the common headers to every response', () => {
    const res = addSecurityHeaders(NextResponse.next(), '/api/transactions', true);
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers.get(key)).toBe(value);
    }
  });
});

function policyHas(policy: string, directive: string): boolean {
  return policy.split(';').some((part) => part.trim() === directive);
}
