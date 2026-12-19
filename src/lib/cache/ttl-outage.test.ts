/**
 * Cache TTL, stale-while-revalidate, single-flight, outage and cleanup behaviour (#1673).
 * Uses the real in-memory client with fake timers so every expiry is deterministic and
 * no network or Redis connection is opened.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const outage = vi.hoisted(() => ({ active: false }));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>();
  const outageError = () => Promise.reject(new Error('ECONNREFUSED: cache unreachable'));
  const failingClient = {
    get: outageError,
    set: outageError,
    del: outageError,
    keys: outageError,
    flushPattern: outageError,
    ping: async () => false,
  };
  return {
    ...actual,
    getCacheClient: () => (outage.active ? failingClient : actual.getCacheClient()),
  };
});

import { logger } from '@/lib/logger';
import { resetCacheClient, getCacheClient } from './client';
import { TTL } from './keys';
import { getCachedRate, getCachedQuote, invalidateRate, warmCache } from './service';

/** Flushes pending microtasks so background revalidation has settled. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe('cache TTL, stale-while-revalidate and cleanup (#1673)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    outage.active = false;
    resetCacheClient();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetCacheClient();
  });

  it('serves the cached value for the whole fresh TTL window', async () => {
    const fetcher = vi.fn().mockResolvedValue(1.25);

    await getCachedRate('usd', fetcher);
    await vi.advanceTimersByTimeAsync((TTL.RATE - 1) * 1000);
    await expect(getCachedRate('usd', fetcher)).resolves.toBe(1.25);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('serves a stale value after the TTL and refreshes it in the background', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(1.25).mockResolvedValueOnce(1.5);

    await getCachedRate('usd', fetcher);
    await vi.advanceTimersByTimeAsync(TTL.RATE * 1000 + 1);

    // Within the stale-while-revalidate window the caller gets the old value immediately...
    await expect(getCachedRate('usd', fetcher)).resolves.toBe(1.25);
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(2);

    // ...and the next caller sees the refreshed value.
    await expect(getCachedRate('usd', fetcher)).resolves.toBe(1.5);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('logs and keeps serving the stale value when background revalidation fails', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(1.25)
      .mockRejectedValueOnce(new Error('upstream 503'));

    await getCachedRate('usd', fetcher);
    await vi.advanceTimersByTimeAsync(TTL.RATE * 1000 + 1);

    await expect(getCachedRate('usd', fetcher)).resolves.toBe(1.25);
    await settle();

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Background revalidation failed for rate:USD'),
      {},
      expect.any(Error),
    );
  });

  it('refetches once both the TTL and the stale window have elapsed', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(1.25).mockResolvedValueOnce(2);

    await getCachedRate('usd', fetcher);
    // Rate entries live for TTL + stale window (2 × TTL); past that the entry is gone.
    await vi.advanceTimersByTimeAsync(TTL.RATE * 2 * 1000 + 1);

    await expect(getCachedRate('usd', fetcher)).resolves.toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('evicts an expired entry from the in-memory store when it is read', async () => {
    await getCachedRate('usd', async () => 1.25);
    const client = getCacheClient() as unknown as { size(): number };
    expect(client.size()).toBe(1);

    await vi.advanceTimersByTimeAsync(TTL.RATE * 2 * 1000 + 1);
    await expect(getCacheClient().get('rate:USD')).resolves.toBeNull();

    expect(client.size()).toBe(0);
  });

  it('sweeps expired entries on write once the store reaches the threshold', async () => {
    const client = getCacheClient();
    for (let i = 0; i < 500; i++) {
      await client.set(`expiring:${i}`, 'v', 1);
    }
    await client.set('durable', 'v');
    const sized = client as unknown as { size(): number };
    expect(sized.size()).toBe(501);

    await vi.advanceTimersByTimeAsync(2000);
    await client.set('trigger', 'v');

    // Every expiring entry was swept; the durable one and the trigger remain.
    expect(sized.size()).toBe(2);
    await expect(client.get('durable')).resolves.toBe('v');
  });

  it('does not evict entries without a TTL when sweeping', async () => {
    const client = getCacheClient() as unknown as {
      set(key: string, value: string, ttl?: number): Promise<void>;
      get(key: string): Promise<string | null>;
      size(): number;
      sweepExpired(now?: number): number;
    };
    for (let i = 0; i < 10; i++) await client.set(`forever:${i}`, 'v');

    expect(client.sweepExpired(Date.now() + 10 * 365 * 24 * 3600 * 1000)).toBe(0);
    expect(client.size()).toBe(10);
  });
});

describe('single-flight cold misses (#1673)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    outage.active = false;
    resetCacheClient();
    vi.clearAllMocks();
  });

  it('does not share a failed fetch with a later caller', async () => {
    const fetcher = vi
      .fn<() => Promise<number>>()
      .mockRejectedValueOnce(new Error('upstream down'))
      .mockResolvedValueOnce(1.4);

    await expect(getCachedRate('eur', fetcher)).rejects.toThrow('upstream down');
    await expect(getCachedRate('eur', fetcher)).resolves.toBe(1.4);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps concurrent misses for different keys independent', async () => {
    const usd = vi.fn().mockResolvedValue(1);
    const eur = vi.fn().mockResolvedValue(2);

    await Promise.all([getCachedRate('usd', usd), getCachedRate('eur', eur)]);

    expect(usd).toHaveBeenCalledTimes(1);
    expect(eur).toHaveBeenCalledTimes(1);
  });

  it('shares one quote fetch across concurrent callers with the same parameters', async () => {
    const fetcher = vi.fn().mockResolvedValue({ amount: 100 });

    const results = await Promise.all([
      getCachedQuote('100', 'usd', 'bank', fetcher),
      getCachedQuote('100', 'usd', 'bank', fetcher),
      getCachedQuote('100', 'usd', 'bank', fetcher),
    ]);

    expect(results).toEqual([{ amount: 100 }, { amount: 100 }, { amount: 100 }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('cache outage (#1673)', () => {
  beforeEach(() => {
    vi.useRealTimers();
    outage.active = true;
    resetCacheClient();
    vi.clearAllMocks();
  });

  afterEach(() => {
    outage.active = false;
  });

  it('serves reads from upstream when the cache cannot be read', async () => {
    const fetcher = vi.fn().mockResolvedValue(1.25);

    await expect(getCachedRate('usd', fetcher)).resolves.toBe(1.25);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Read failed for rate:USD'),
      {},
      expect.any(Error),
    );
  });

  it('returns the upstream value when the cache cannot be written', async () => {
    const fetcher = vi.fn().mockResolvedValue({ amount: 7 });

    await expect(getCachedQuote('7', 'usd', 'bank', fetcher)).resolves.toEqual({ amount: 7 });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Read failed for quote:USD:7:bank'),
      {},
      expect.any(Error),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Write failed for quote:USD:7:bank'),
      {},
      expect.any(Error),
    );
  });

  it('surfaces invalidation failures so callers know the entry was not purged', async () => {
    await expect(invalidateRate('usd')).rejects.toThrow('ECONNREFUSED');
  });

  it('skips warm-up without fetching when the cache is unavailable', async () => {
    await expect(warmCache()).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith('[cache] Cache unavailable — skipping warm-up');
  });
});
