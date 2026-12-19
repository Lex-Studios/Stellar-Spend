/**
 * Route-level cache middleware: HIT/MISS, cacheability rules and invalidation (#1673).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
const flushPattern = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('./client', () => ({
  getCacheClient: () => ({
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
    },
    flushPattern,
  }),
}));

import { invalidateCachePattern, setCacheHeaders, withCaching } from './middleware';
import { NextResponse } from 'next/server';

const jsonHandler = (body: unknown, init: ResponseInit = {}) =>
  vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
        ...init,
      }),
  );

describe('withCaching (#1673)', () => {
  beforeEach(() => {
    store.clear();
    flushPattern.mockClear();
  });

  it('calls the handler and stores the body on a miss', async () => {
    const handler = jsonHandler({ rate: 1.2 });

    const response = await withCaching({ key: 'rate:USD', ttl: 30 }, handler);

    expect(response.headers.get('X-Cache')).toBe('MISS');
    await expect(response.json()).resolves.toEqual({ rate: 1.2 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(store.get('rate:USD')).toBe(JSON.stringify({ rate: 1.2 }));
  });

  it('serves the stored body without calling the handler on a hit', async () => {
    store.set('rate:USD', JSON.stringify({ rate: 1.3 }));
    const handler = jsonHandler({ rate: 9 });

    const response = await withCaching({ key: 'rate:USD', ttl: 30 }, handler);

    expect(response.headers.get('X-Cache')).toBe('HIT');
    await expect(response.json()).resolves.toEqual({ rate: 1.3 });
    expect(handler).not.toHaveBeenCalled();
  });

  it('sets Cache-Control with the TTL and defaults stale-while-revalidate to the TTL', async () => {
    const response = await withCaching({ key: 'k', ttl: 45 }, jsonHandler({}));

    expect(response.headers.get('Cache-Control')).toBe(
      'public, max-age=45, stale-while-revalidate=45',
    );
  });

  it('uses the configured stale-while-revalidate window on a hit', async () => {
    store.set('k', '{}');

    const response = await withCaching(
      { key: 'k', ttl: 10, staleWhileRevalidate: 120 },
      jsonHandler({}),
    );

    expect(response.headers.get('Cache-Control')).toBe(
      'public, max-age=10, stale-while-revalidate=120',
    );
  });

  it('does not store error responses', async () => {
    const handler = jsonHandler({ error: 'down' }, { status: 503 });

    const response = await withCaching({ key: 'k', ttl: 30 }, handler);

    expect(response.status).toBe(503);
    expect(store.has('k')).toBe(false);
  });

  it('does not store non-JSON responses', async () => {
    const handler = vi.fn(async () => new Response('<html></html>', { status: 200 }));

    await withCaching({ key: 'page', ttl: 30 }, handler);

    expect(store.has('page')).toBe(false);
  });
});

describe('setCacheHeaders (#1673)', () => {
  it('applies Cache-Control with an explicit stale window', () => {
    const response = setCacheHeaders(NextResponse.json({}), 60, 300);

    expect(response.headers.get('Cache-Control')).toBe(
      'public, max-age=60, stale-while-revalidate=300',
    );
  });

  it('falls back to the TTL for the stale window when none is given', () => {
    const response = setCacheHeaders(NextResponse.json({}), 60);

    expect(response.headers.get('Cache-Control')).toBe(
      'public, max-age=60, stale-while-revalidate=60',
    );
  });
});

describe('invalidateCachePattern (#1673)', () => {
  it('flushes keys matching the pattern', async () => {
    await invalidateCachePattern('quote:*');

    expect(flushPattern).toHaveBeenCalledWith('quote:*');
  });
});
