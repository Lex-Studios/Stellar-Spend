import { describe, it, expect } from 'vitest';
import { parseAmount, parseAmountOrZero } from './transaction-values';

describe('parseAmount', () => {
  it('parses decimal strings', () => {
    expect(parseAmount('12.5')).toBe(12.5);
    expect(parseAmount('0')).toBe(0);
  });

  it('returns NaN for missing or invalid values so range checks exclude them', () => {
    expect(parseAmount(undefined)).toBeNaN();
    expect(parseAmount(null)).toBeNaN();
    expect(parseAmount('')).toBeNaN();
    expect(parseAmount('abc')).toBeNaN();
  });
});

describe('parseAmountOrZero', () => {
  it('parses valid values and maps invalid ones to 0', () => {
    expect(parseAmountOrZero('7.25')).toBe(7.25);
    expect(parseAmountOrZero(undefined)).toBe(0);
    expect(parseAmountOrZero(null)).toBe(0);
    expect(parseAmountOrZero('')).toBe(0);
    expect(parseAmountOrZero('not-a-number')).toBe(0);
  });
});
