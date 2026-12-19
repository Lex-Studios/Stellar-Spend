/**
 * Start-up cache warm-up and metrics (#1673). Dependencies are mocked; no upstream calls.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const client = vi.hoisted(() => ({
  ping: vi.fn(async () => true),
  get: vi.fn(async (): Promise<string | null> => null),
  set: vi.fn(async () => {}),
  del: vi.fn(async () => {}),
  flushPattern: vi.fn(async () => {}),
}));
vi.mock('./client', () => ({
  getCacheClient: () => client,
}));

const { getCurrencies, fxGetRate } = vi.hoisted(() => ({
  getCurrencies: vi.fn(async () => [{ code: 'NGN' }]),
  fxGetRate: vi.fn(async () => 1500),
}));
vi.mock('../currencies', () => ({ getCurrencies }));
vi.mock('../services/fx-rate.service', () => ({
  fxRateService: { getRate: fxGetRate },
}));

import { logger } from '@/lib/logger';
import { getCacheMetrics, getCachedRate, warmCache } from './service';

describe('warmCache (#1673)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.ping.mockResolvedValue(true);
    client.get.mockResolvedValue(null);
  });

  it('warms the currency list and the NGN rate when the cache is reachable', async () => {
    await warmCache();

    expect(getCurrencies).toHaveBeenCalledTimes(1);
    expect(fxGetRate).toHaveBeenCalledWith('NGN');
    expect(logger.info).toHaveBeenCalledWith('[cache] Cache warm-up complete');
  });

  it('keeps warming the rate when the currency list fails', async () => {
    getCurrencies.mockRejectedValueOnce(new Error('currency API down'));

    await warmCache();

    expect(logger.warn).toHaveBeenCalledWith(
      '[cache] Failed to warm currencies:',
      expect.any(Error),
    );
    expect(fxGetRate).toHaveBeenCalledWith('NGN');
  });

  it('completes without throwing when the NGN rate fails', async () => {
    fxGetRate.mockRejectedValueOnce(new Error('fx down'));

    await expect(warmCache()).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith('[cache] Failed to warm NGN rate:', expect.any(Error));
  });
});

describe('cache metrics (#1673)', () => {
  it('reports a copy of the hit, miss and stale counters', async () => {
    client.get.mockResolvedValue(null);
    await getCachedRate('ghs', async () => 2);

    const snapshot = getCacheMetrics();
    snapshot.misses = 999;

    expect(getCacheMetrics().misses).not.toBe(999);
    expect(getCacheMetrics().misses).toBeGreaterThan(0);
  });
});
