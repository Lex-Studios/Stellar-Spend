/**
 * Cache warm-up writes envelopes the service can read back (#1673).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { set } = vi.hoisted(() => ({ set: vi.fn(async () => {}) }));
vi.mock('./client', () => ({
  getCacheClient: () => ({ set }),
}));

import { logger } from '@/lib/logger';
import { CacheKey, TTL } from './keys';
import { HOT_CORRIDORS, warmAllCaches, warmCurrenciesCache, warmQuoteCache } from './warming';

describe('cache warming (#1673)', () => {
  beforeEach(() => {
    set.mockReset();
    set.mockImplementation(async () => {});
    vi.clearAllMocks();
  });

  it('warms one quote per hot corridor using the quote key and TTL', async () => {
    await warmQuoteCache();

    expect(set).toHaveBeenCalledTimes(HOT_CORRIDORS.length);
    for (const { currency, amount } of HOT_CORRIDORS) {
      expect(set).toHaveBeenCalledWith(
        CacheKey.quote(amount, currency, 'USDC'),
        expect.any(String),
        TTL.QUOTE,
      );
    }
    expect(logger.info).toHaveBeenCalledWith('cache.warming.quotes.complete', {
      succeeded: HOT_CORRIDORS.length,
      total: HOT_CORRIDORS.length,
    });
  });

  it('stores warmed values in the { value, timestamp } envelope the cache service reads', async () => {
    await warmCurrenciesCache();

    const [, payload] = set.mock.calls[0] as unknown as [string, string];
    const entry = JSON.parse(payload);
    expect(entry.value).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'NGN' })]));
    expect(typeof entry.timestamp).toBe('number');
  });

  it('warms the currency list under its key and TTL', async () => {
    await warmCurrenciesCache();

    expect(set).toHaveBeenCalledWith(CacheKey.currencies(), expect.any(String), TTL.CURRENCIES);
  });

  it('logs and continues when a single quote write fails', async () => {
    set.mockRejectedValueOnce(new Error('write failed'));

    await warmQuoteCache();

    expect(logger.error).toHaveBeenCalledWith(
      'cache.warming.quote.failed',
      expect.objectContaining({ currency: expect.any(String) }),
      expect.any(Error),
    );
    expect(logger.info).toHaveBeenCalledWith('cache.warming.quotes.complete', {
      succeeded: HOT_CORRIDORS.length,
      total: HOT_CORRIDORS.length,
    });
  });

  it('logs and does not throw when the currency write fails', async () => {
    set.mockRejectedValueOnce(new Error('write failed'));

    await expect(warmCurrenciesCache()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      'cache.warming.currencies.failed',
      {},
      expect.any(Error),
    );
  });

  it('warms every family when warming all caches', async () => {
    await warmAllCaches();

    expect(set).toHaveBeenCalledWith(CacheKey.currencies(), expect.any(String), TTL.CURRENCIES);
    expect(logger.info).toHaveBeenCalledWith('cache.warming.start');
    expect(logger.info).toHaveBeenCalledWith(
      'cache.warming.complete',
      expect.objectContaining({ durationMs: expect.any(Number) }),
    );
  });
});
