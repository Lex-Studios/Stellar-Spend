/**
 * Shared fee calculation constants used across backend and contracts.
 * Single source of truth to prevent drift between UI estimates and on-chain results.
 */

export const FEE_CONSTANTS = {
  // Stablecoin fee percentage (0.5% = 50 basis points)
  STABLECOIN_FEE_PERCENTAGE: 0.5,
  STABLECOIN_FEE_BASIS_POINTS: 50,

  // Paycrest fee percentage (1.0% = 100 basis points)
  PAYCREST_FEE_PERCENTAGE: 1.0,
  PAYCREST_FEE_BASIS_POINTS: 100,

  // Base Stellar network fee (in XLM)
  NETWORK_FEE_XLM: '0.00001',
  NETWORK_FEE_STROOPS: 100,

  // Platform fee applied to the entered amount (0.35% = 35 basis points)
  PLATFORM_FEE_PERCENTAGE: 0.35,

  // Maximum fee rate (5% = 500 basis points)
  MAX_FEE_BASIS_POINTS: 500,
  MAX_FEE_PERCENTAGE: 5.0,
} as const;

/** Canonical fee method identifiers accepted by quote endpoints. */
export type NormalizedFeeMethod = 'stablecoin' | 'native';

/**
 * Maps every accepted fee-method alias to its canonical value.
 * Single definition shared by quote services and API routes.
 */
export const FEE_METHOD_MAP: Readonly<Record<string, NormalizedFeeMethod>> = {
  USDC: 'stablecoin',
  stablecoin: 'stablecoin',
  XLM: 'native',
  native: 'native',
};

/**
 * Resolve a raw fee-method alias to its canonical value, or `undefined` if unknown.
 */
export function normalizeFeeMethod(feeMethod: string): NormalizedFeeMethod | undefined {
  return Object.prototype.hasOwnProperty.call(FEE_METHOD_MAP, feeMethod)
    ? FEE_METHOD_MAP[feeMethod]
    : undefined;
}

/** Stablecoin fee percentage as a string, for APIs that take decimal strings. */
export const STABLECOIN_FEE_PERCENTAGE_STRING = String(FEE_CONSTANTS.STABLECOIN_FEE_PERCENTAGE);

/**
 * Calculate fee in basis points for a given amount.
 * Basis points = percentage * 100 (e.g., 50 basis points = 0.5%)
 */
export function calculateBasisPointsFee(amount: number | string, basisPoints: number): number {
  const amountNum = typeof amount === 'string' ? parseFloat(amount) : amount;
  return (amountNum * basisPoints) / 10000;
}

/**
 * Convert percentage to basis points.
 */
export function percentageToBasisPoints(percentage: number): number {
  return percentage * 100;
}

/**
 * Validate that a basis points value is within acceptable range.
 */
export function isValidBasisPoints(basisPoints: number): boolean {
  return basisPoints >= 0 && basisPoints <= FEE_CONSTANTS.MAX_FEE_BASIS_POINTS;
}
