/**
 * Amount parsing shared by transaction search (range filters) and transaction
 * analytics (fee and volume aggregation). Both read the same persisted
 * decimal-string fields, so they must agree on what a valid amount is.
 */

/**
 * Parse a persisted decimal-string amount.
 * Returns `NaN` when the value is missing or not a number, so comparisons
 * against it are always false (an invalid amount never satisfies a range).
 */
export function parseAmount(value: string | null | undefined): number {
  if (value === null || value === undefined || value === '') return Number.NaN;
  return Number.parseFloat(value);
}

/**
 * Like {@link parseAmount}, but maps missing or invalid values to `0`, so
 * they contribute nothing when summing fees or volumes.
 */
export function parseAmountOrZero(value: string | null | undefined): number {
  const parsed = parseAmount(value);
  return Number.isFinite(parsed) ? parsed : 0;
}
