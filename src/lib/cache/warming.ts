/**
 * Cache Warming
 *
 * Pre-populate cache with popular corridors to improve hit rate.
 * Run on server startup or via scheduled cron.
 */

import { logger } from '@/lib/logger';
import { getCacheClient } from './client';
import { CacheKey, TTL } from './keys';

/** Corridors pre-fetched on warm-up. Mock data: replace with the real hot-corridor source. */
export const HOT_CORRIDORS: ReadonlyArray<{ currency: string; amount: string }> = [
  { currency: 'NGN', amount: '100' },
  { currency: 'NGN', amount: '500' },
  { currency: 'KES', amount: '100' },
];

/**
 * Serialises a value in the `{ value, timestamp }` envelope that `service.ts` reads,
 * so warmed entries are treated as fresh cache hits rather than invalid entries.
 */
function toEntry<T>(value: T): string {
  return JSON.stringify({ value, timestamp: Date.now() });
}

/**
 * Warm quote cache for popular corridors
 */
export async function warmQuoteCache(): Promise<void> {
  logger.info('cache.warming.quotes.start');

  const results = await Promise.allSettled(
    HOT_CORRIDORS.map(async ({ currency, amount }) => {
      try {
        // Mock quote fetch - replace with actual API call
        const quote = {
          destinationAmount: (parseFloat(amount) * 1500).toString(),
          rate: 1500,
          currency,
          bridgeFee: '0.5',
          payoutFee: '2.0',
          estimatedTime: 300,
        };

        const key = CacheKey.quote(amount, currency, 'USDC');
        await getCacheClient().set(key, toEntry(quote), TTL.QUOTE);
        logger.debug('cache.warming.quote.warmed', { currency, amount });
      } catch (error) {
        logger.error('cache.warming.quote.failed', { currency, amount }, error);
      }
    }),
  );

  const succeeded = results.filter((r) => r.status === 'fulfilled').length;
  logger.info('cache.warming.quotes.complete', { succeeded, total: HOT_CORRIDORS.length });
}

/**
 * Warm currencies cache
 */
export async function warmCurrenciesCache(): Promise<void> {
  logger.info('cache.warming.currencies.start');

  try {
    // Mock currency list - replace with actual API call
    const currencies = [
      { code: 'NGN', name: 'Nigerian Naira', symbol: '₦' },
      { code: 'USD', name: 'US Dollar', symbol: '$' },
      { code: 'EUR', name: 'Euro', symbol: '€' },
      { code: 'GBP', name: 'British Pound', symbol: '£' },
    ];

    await getCacheClient().set(CacheKey.currencies(), toEntry(currencies), TTL.CURRENCIES);
    logger.info('cache.warming.currencies.complete');
  } catch (error) {
    logger.error('cache.warming.currencies.failed', {}, error);
  }
}

/**
 * Warm all enabled caches
 */
export async function warmAllCaches(): Promise<void> {
  logger.info('cache.warming.start');
  const start = Date.now();

  await Promise.allSettled([warmQuoteCache(), warmCurrenciesCache()]);

  const durationMs = Date.now() - start;
  logger.info('cache.warming.complete', { durationMs });
}
