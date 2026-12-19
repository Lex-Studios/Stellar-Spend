export interface CacheEntry {
  status: string;
  raw: unknown;
  cachedAt: number; // Date.now()
  isTerminal: boolean;
}

const TTL_MS = 3000; // 3 seconds for non-terminal entries
const TERMINAL_RETENTION_MS = 60_000; // 60 seconds minimum for terminal entries

// Module-level singleton cache — keyed by `${NODE_ENV}:${id}`
const cache = new Map<string, CacheEntry>();

function buildKey(id: string): string {
  return `${process.env.NODE_ENV ?? 'development'}:${id}`;
}

export function get(id: string): CacheEntry | undefined {
  return cache.get(buildKey(id));
}

/** Once the cache holds this many entries, `set` also evicts stale ones. */
const PRUNE_THRESHOLD = 500;

export function set(id: string, entry: CacheEntry): void {
  if (cache.size >= PRUNE_THRESHOLD) {
    prune();
  }
  cache.set(buildKey(id), entry);
}

/**
 * Returns true if the entry is still fresh and should be served from cache.
 * - Non-terminal: fresh if age < TTL_MS (3s)
 * - Terminal: retained for at least TERMINAL_RETENTION_MS (60s)
 */
export function isFresh(entry: CacheEntry): boolean {
  const age = Date.now() - entry.cachedAt;
  if (entry.isTerminal) {
    return age < TERMINAL_RETENTION_MS;
  }
  return age < TTL_MS;
}

/**
 * Evicts entries that are no longer fresh so long-running servers do not grow the cache
 * without bound (#1673). Returns the number of entries removed.
 */
export function prune(): number {
  let removed = 0;
  for (const [key, entry] of cache) {
    if (!isFresh(entry)) {
      cache.delete(key);
      removed++;
    }
  }
  return removed;
}

export function clear(): void {
  cache.clear();
}

/** Number of entries currently held, including stale ones not yet pruned. */
export function size(): number {
  return cache.size;
}
