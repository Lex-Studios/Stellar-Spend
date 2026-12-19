/**
 * Cache client factory and in-memory fallback (#1673).
 * Redis is never contacted: REDIS_URL is only set in a test that expects the fallback.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { logger } from '@/lib/logger';
import { getCacheClient, resetCacheClient } from './client';

describe('getCacheClient (#1673)', () => {
  const originalRedisUrl = process.env.REDIS_URL;

  beforeEach(() => {
    vi.useFakeTimers();
    delete process.env.REDIS_URL;
    resetCacheClient();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalRedisUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = originalRedisUrl;
    resetCacheClient();
  });

  it('falls back to the in-memory store and warns when REDIS_URL is unset', () => {
    getCacheClient();
    expect(logger.warn).toHaveBeenCalledWith(
      '[cache] REDIS_URL not set — using in-memory cache fallback',
    );
  });

  it('reuses the same client instance until it is reset', () => {
    const first = getCacheClient();
    expect(getCacheClient()).toBe(first);

    resetCacheClient();
    expect(getCacheClient()).not.toBe(first);
  });

  it('falls back to the in-memory store when REDIS_URL is set but ioredis is unavailable', async () => {
    process.env.REDIS_URL = 'redis://cache.internal:6379';

    const client = getCacheClient();

    expect(logger.warn).toHaveBeenCalledWith(
      '[cache] ioredis not available — using in-memory cache fallback',
    );
    await expect(client.ping()).resolves.toBe(true);
  });

  it('round-trips values and deletes them', async () => {
    const client = getCacheClient();

    await client.set('k', 'v');
    await expect(client.get('k')).resolves.toBe('v');

    await client.del('k');
    await expect(client.get('k')).resolves.toBeNull();
  });

  it('returns null for keys that were never set', async () => {
    await expect(getCacheClient().get('missing')).resolves.toBeNull();
  });

  it('keeps values without a TTL indefinitely', async () => {
    const client = getCacheClient();
    await client.set('forever', 'v');

    await vi.advanceTimersByTimeAsync(365 * 24 * 3600 * 1000);

    await expect(client.get('forever')).resolves.toBe('v');
  });

  it('expires values after their TTL', async () => {
    const client = getCacheClient();
    await client.set('short', 'v', 5);

    await vi.advanceTimersByTimeAsync(5000);
    await expect(client.get('short')).resolves.toBe('v');

    await vi.advanceTimersByTimeAsync(1);
    await expect(client.get('short')).resolves.toBeNull();
  });

  it('lists keys matching a wildcard pattern', async () => {
    const client = getCacheClient();
    await client.set('quote:USD:1:bank', 'a');
    await client.set('quote:EUR:1:bank', 'b');
    await client.set('rate:USD', 'c');

    await expect(client.keys('quote:*')).resolves.toEqual(['quote:USD:1:bank', 'quote:EUR:1:bank']);
    await expect(client.keys('rate:*')).resolves.toEqual(['rate:USD']);
  });

  it('flushes only the keys that match a pattern', async () => {
    const client = getCacheClient();
    await client.set('quote:USD:1:bank', 'a');
    await client.set('quote:EUR:1:bank', 'b');
    await client.set('rate:USD', 'c');

    await client.flushPattern('quote:*');

    await expect(client.keys('*')).resolves.toEqual(['rate:USD']);
    await expect(client.get('rate:USD')).resolves.toBe('c');
  });

  it('reports the in-memory store as reachable', async () => {
    await expect(getCacheClient().ping()).resolves.toBe(true);
  });
});
