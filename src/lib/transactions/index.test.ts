import { describe, it, expect } from 'vitest';
import * as Transactions from './index';

describe('@/lib/transactions barrel export', () => {
  it('exposes the public API of each transaction module', () => {
    expect(typeof Transactions.mergeTransactionHistories).toBe('function');
    expect(typeof Transactions.validateSplit).toBe('function');
    expect(typeof Transactions.calculateSplitFees).toBe('function');
    expect(typeof Transactions.reconcileSplit).toBe('function');
    expect(typeof Transactions.SplitStorage).toBe('function');
    expect(typeof Transactions.TransactionSearchService).toBe('function');
    expect(typeof Transactions.buildTransactionAnalyticsReport).toBe('function');
    expect(typeof Transactions.getTransactionAnalytics).toBe('function');
    expect(typeof Transactions.isValidTransition).toBe('function');
  });

  it('does not expose removed dead code', () => {
    const removed = [
      'InvalidTransitionError',
      'PAYOUT_TRANSITIONS',
      'TRADE_TRANSITIONS',
      'executeSplit',
    ];
    for (const name of removed) {
      expect(name in Transactions).toBe(false);
    }
  });
});
