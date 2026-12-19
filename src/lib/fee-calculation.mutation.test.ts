/**
 * Mutation-killing tests for src/lib/fee-calculation.ts (#1683).
 *
 * Targets the money path: every branch of the fee helpers (native vs
 * stablecoin, invalid-input guards, boundary comparisons, optional contract
 * fee) and the exact truncation behaviour that the fee maths relies on.
 * Pure functions only; no network, no clock, no randomness.
 */

import { describe, expect, it } from 'vitest';
import type { ResourceFeeEstimate } from './stellar/resource-fee-estimator';
import {
  calculateAllFees,
  calculateAmountAfterFees,
  calculateBridgeFee,
  calculateNetworkFee,
  calculatePaycrestFee,
  calculateTotalFees,
  getDetailedFeeBreakdown,
} from './fee-calculation';

describe('calculateBridgeFee', () => {
  it('returns exactly "0" for the native method regardless of amount', () => {
    expect(calculateBridgeFee('100', 'native')).toBe('0');
    expect(calculateBridgeFee('not-a-number', 'native')).toBe('0');
  });

  it('charges 0.5% for the stablecoin method, to six decimals', () => {
    expect(calculateBridgeFee('100', 'stablecoin')).toBe('0.500000');
    expect(calculateBridgeFee('1', 'stablecoin')).toBe('0.005000');
  });

  it('truncates toward zero rather than rounding up', () => {
    // 1.1234567 * 0.5% = 0.0056172835 -> 0.005617 (not 0.005618)
    expect(calculateBridgeFee('1.1234567', 'stablecoin')).toBe('0.005617');
  });

  it('accepts a very small positive amount', () => {
    expect(calculateBridgeFee('0.01', 'stablecoin')).toBe('0.000050');
  });

  it.each(['0', '-0.01', '-50'])('rejects a non-positive amount (%s)', (amount) => {
    expect(() => calculateBridgeFee(amount, 'stablecoin')).toThrow(
      'Invalid amount for fee calculation',
    );
  });

  it.each(['', 'abc', 'NaN'])('rejects a non-numeric amount (%j)', (amount) => {
    expect(() => calculateBridgeFee(amount, 'stablecoin')).toThrow(
      'Invalid amount for fee calculation',
    );
  });
});

describe('calculateNetworkFee', () => {
  it('is "0" for stablecoin (paid in USDC) and the XLM base fee for native', () => {
    expect(calculateNetworkFee('stablecoin')).toBe('0');
    expect(calculateNetworkFee('native')).toBe('0.00001');
  });
});

describe('calculatePaycrestFee', () => {
  it('charges 1% of the receive amount, to two decimals', () => {
    expect(calculatePaycrestFee('100')).toBe('1.00');
    expect(calculatePaycrestFee('158202')).toBe('1582.02');
  });

  it('truncates to two decimals rather than rounding', () => {
    expect(calculatePaycrestFee('1000.555')).toBe('10.00');
    expect(calculatePaycrestFee('99.99')).toBe('0.99');
  });

  it('returns "0" for zero, negative and non-numeric input', () => {
    expect(calculatePaycrestFee('0')).toBe('0');
    expect(calculatePaycrestFee('-100')).toBe('0');
    expect(calculatePaycrestFee('')).toBe('0');
    expect(calculatePaycrestFee('abc')).toBe('0');
  });
});

describe('calculateTotalFees', () => {
  it('sums bridge, network and paycrest fees to six decimals', () => {
    expect(calculateTotalFees('0.5', '0.00001', '1.00', 'USDC')).toBe('1.500010');
  });

  it('adds the contract resource fee when supplied', () => {
    expect(calculateTotalFees('0.5', '0', '1.00', 'USDC', '0.25')).toBe('1.750000');
  });

  it('ignores an empty contract resource fee string', () => {
    expect(calculateTotalFees('0.5', '0', '1.00', 'USDC', '')).toBe('1.500000');
  });

  it('treats unparseable components as zero', () => {
    expect(calculateTotalFees('abc', '', 'NaN', 'USDC')).toBe('0.000000');
    expect(calculateTotalFees('2', 'x', '3', 'USDC')).toBe('5.000000');
  });
});

describe('calculateAmountAfterFees', () => {
  it('subtracts the total fee from the amount', () => {
    expect(calculateAmountAfterFees('100', '0.5')).toBe('99.500000');
  });

  it('returns "0" when the fee equals the amount exactly', () => {
    expect(calculateAmountAfterFees('100', '100')).toBe('0');
  });

  it('returns "0" rather than a negative value when the fee exceeds the amount', () => {
    expect(calculateAmountAfterFees('10', '25')).toBe('0');
  });

  it('throws when the amount is not numeric', () => {
    expect(() => calculateAmountAfterFees('abc', '1')).toThrow('Invalid amounts for calculation');
  });

  it('throws when the fee is not numeric', () => {
    expect(() => calculateAmountAfterFees('100', 'abc')).toThrow('Invalid amounts for calculation');
  });
});

describe('calculateAllFees', () => {
  it('stablecoin with a receive amount: bridge and paycrest fees, no network fee', async () => {
    const result = await calculateAllFees({
      amount: '100',
      currency: 'NGN',
      feeMethod: 'stablecoin',
      receiveAmount: '1000',
    });

    expect(result).toEqual({
      bridgeFee: '0.500000',
      networkFee: '0',
      paycrestFee: '10.00',
      contractResourceFee: undefined,
      totalFee: '10.500000',
      amount: '100',
      amountAfterFees: '89.500000',
      currency: 'NGN',
    });
  });

  it('native method: no bridge fee, charges the XLM network fee', async () => {
    const result = await calculateAllFees({
      amount: '100',
      currency: 'XLM',
      feeMethod: 'native',
    });

    expect(result.bridgeFee).toBe('0');
    expect(result.networkFee).toBe('0.00001');
    expect(result.paycrestFee).toBe('0');
    expect(result.totalFee).toBe('0.000010');
    expect(result.amountAfterFees).toBe('99.999990');
  });

  it('omits the paycrest fee when no receive amount is given', async () => {
    const result = await calculateAllFees({
      amount: '50',
      currency: 'USDC',
      feeMethod: 'stablecoin',
    });

    expect(result.paycrestFee).toBe('0');
  });

  it('includes the contract resource estimate in the total when present', async () => {
    const estimate = { estimatedFeeXLM: '0.2' } as unknown as ResourceFeeEstimate;

    const result = await calculateAllFees({
      amount: '100',
      currency: 'USDC',
      feeMethod: 'stablecoin',
      contractResourceEstimate: estimate,
    });

    expect(result.contractResourceFee).toBe('0.2');
    expect(result.totalFee).toBe('0.700000');
    expect(result.amountAfterFees).toBe('99.300000');
  });

  it('propagates the validation error for a non-positive stablecoin amount', async () => {
    await expect(
      calculateAllFees({ amount: '0', currency: 'USDC', feeMethod: 'stablecoin' }),
    ).rejects.toThrow('Invalid amount for fee calculation');
  });
});

describe('getDetailedFeeBreakdown', () => {
  it('describes the stablecoin bridge fee and the USDC network fee', async () => {
    const result = await getDetailedFeeBreakdown({
      amount: '100',
      currency: 'NGN',
      feeMethod: 'stablecoin',
      receiveAmount: '1000',
    });

    expect(result.breakdown.bridge).toEqual({
      fee: '0.500000',
      percentage: '0.5%',
      description: 'Bridge fee for USDC transactions',
    });
    expect(result.breakdown.network).toEqual({
      fee: '0',
      description: 'No network fee (paid in USDC)',
    });
    expect(result.breakdown.paycrest).toEqual({
      fee: '10.00',
      percentage: '1%',
      description: 'Paycrest processing fee',
    });
  });

  it('describes the native method with no bridge fee and the XLM network fee', async () => {
    const result = await getDetailedFeeBreakdown({
      amount: '100',
      currency: 'XLM',
      feeMethod: 'native',
    });

    expect(result.breakdown.bridge).toEqual({
      fee: '0',
      percentage: '0%',
      description: 'No bridge fee for XLM transactions',
    });
    expect(result.breakdown.network).toEqual({
      fee: '0.00001',
      description: 'Stellar network transaction fee',
    });
  });

  it('keeps the flat fields of the basic breakdown', async () => {
    const result = await getDetailedFeeBreakdown({
      amount: '100',
      currency: 'USDC',
      feeMethod: 'stablecoin',
    });

    expect(result.totalFee).toBe('0.500000');
    expect(result.amount).toBe('100');
    expect(result.currency).toBe('USDC');
  });
});
