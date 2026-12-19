import { describe, it, expect } from 'vitest';
import { isValidTransition, type TradeState } from './transaction-status';

describe('isValidTransition', () => {
  it('allows each forward step of the trade lifecycle', () => {
    const path: TradeState[] = [
      'draft',
      'quoted',
      'source_tx_submitted',
      'bridge_pending',
      'bridge_completed',
      'payout_order_created',
      'destination_tx_submitted',
      'payout_pending',
      'completed',
    ];
    for (let i = 0; i < path.length - 1; i++) {
      expect(isValidTransition(path[i], path[i + 1])).toBe(true);
    }
  });

  it('allows failure from every non-terminal state', () => {
    expect(isValidTransition('quoted', 'failed')).toBe(true);
    expect(isValidTransition('payout_pending', 'failed')).toBe(true);
  });

  it('rejects skipped, backwards and terminal-state transitions', () => {
    expect(isValidTransition('draft', 'completed')).toBe(false);
    expect(isValidTransition('quoted', 'draft')).toBe(false);
    expect(isValidTransition('completed', 'draft')).toBe(false);
    expect(isValidTransition('failed', 'quoted')).toBe(false);
  });
});
