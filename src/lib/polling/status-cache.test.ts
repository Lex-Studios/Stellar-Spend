/**
 * Status cache TTLs and cleanup (#1673). Uses fake timers so expiry is deterministic.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clear, get, isFresh, prune, set, size, type CacheEntry } from './status-cache';

function entry(overrides: Partial<CacheEntry> = {}): CacheEntry {
  return {
    status: 'pending',
    raw: { ok: true },
    cachedAt: Date.now(),
    isTerminal: false,
    ...overrides,
  };
}

describe('status cache TTL and cleanup (#1673)', () => {
  const originalEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.useFakeTimers();
    clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.NODE_ENV = originalEnv;
    clear();
  });

  describe('isFresh', () => {
    it('treats a non-terminal entry as fresh for 3 seconds', () => {
      const e = entry({ cachedAt: Date.now() });

      vi.advanceTimersByTime(2999);
      expect(isFresh(e)).toBe(true);

      vi.advanceTimersByTime(1);
      expect(isFresh(e)).toBe(false);
    });

    it('retains a terminal entry for at least 60 seconds', () => {
      const e = entry({ isTerminal: true, status: 'completed', cachedAt: Date.now() });

      vi.advanceTimersByTime(59_999);
      expect(isFresh(e)).toBe(true);

      vi.advanceTimersByTime(1);
      expect(isFresh(e)).toBe(false);
    });
  });

  describe('keys', () => {
    it('stores entries under the current NODE_ENV so environments do not collide', () => {
      process.env.NODE_ENV = 'test';
      set('tx-1', entry({ status: 'test-status' }));

      process.env.NODE_ENV = 'production';
      expect(get('tx-1')).toBeUndefined();

      process.env.NODE_ENV = 'test';
      expect(get('tx-1')?.status).toBe('test-status');
    });

    it('returns undefined for an unknown id', () => {
      expect(get('nope')).toBeUndefined();
    });
  });

  describe('prune', () => {
    it('removes stale entries and keeps fresh ones', () => {
      set('old', entry({ cachedAt: Date.now() }));
      vi.advanceTimersByTime(5000);
      set('fresh', entry({ cachedAt: Date.now() }));

      expect(size()).toBe(2);
      expect(prune()).toBe(1);

      expect(get('old')).toBeUndefined();
      expect(get('fresh')).toBeDefined();
      expect(size()).toBe(1);
    });

    it('keeps terminal entries that are still inside their retention window', () => {
      set('done', entry({ isTerminal: true, status: 'completed', cachedAt: Date.now() }));
      vi.advanceTimersByTime(30_000);

      expect(prune()).toBe(0);
      expect(get('done')).toBeDefined();
    });

    it('returns zero when there is nothing to prune', () => {
      expect(prune()).toBe(0);
    });
  });

  it('prunes stale entries automatically once the cache reaches its threshold', () => {
    for (let i = 0; i < 500; i++) {
      set(`stale-${i}`, entry({ cachedAt: Date.now() }));
    }
    vi.advanceTimersByTime(10_000);
    expect(size()).toBe(500);

    set('new', entry({ cachedAt: Date.now() }));

    expect(size()).toBe(1);
    expect(get('new')).toBeDefined();
  });

  it('clear empties the cache', () => {
    set('a', entry());
    set('b', entry());

    clear();

    expect(size()).toBe(0);
  });
});
