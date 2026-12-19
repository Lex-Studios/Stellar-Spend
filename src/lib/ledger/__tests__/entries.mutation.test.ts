/**
 * Mutation-killing tests for src/lib/ledger/entries.ts (#1683).
 *
 * Pins the exact SQL parameter order, default values, error mapping and
 * balance arithmetic so that surviving mutants (flipped operators, dropped
 * defaults, swapped entry types) are caught. Deterministic: the DB is mocked
 * and the clock is faked.
 */

import { createHash } from 'crypto';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const poolQueryMock = vi.hoisted(() => vi.fn());

vi.mock('@/lib/db', () => ({
  pool: { query: poolQueryMock },
}));

vi.mock('@/lib/db/client', () => ({
  pool: { query: poolQueryMock },
}));

// Run the transaction callback against the same mocked query so no BEGIN/COMMIT is issued.
vi.mock('@/lib/db/transaction', () => ({
  withTransaction: (cb: (client: { query: typeof poolQueryMock }) => Promise<unknown>) =>
    cb({ query: poolQueryMock }),
}));

import {
  LedgerError,
  getEntriesByAccount,
  getEntriesByTransaction,
  recordDoubleEntry,
  recordEntry,
  recordFeeCapture,
  seedStandardAccounts,
  verifyAllAccountsBalanced,
  verifyBalances,
} from '../entries';

const FIXED_NOW = new Date('2026-03-01T10:00:00.000Z').getTime();

function rowFor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'row-1',
    transaction_id: 'tx_1',
    account_id: 'asset_cash',
    entry_type: 'debit',
    amount: '10.00',
    currency: 'USDC',
    description: 'desc',
    reference_type: 'transaction',
    reference_id: 'tx_1',
    entry_hash: 'hash-1',
    created_at: String(FIXED_NOW),
    ...overrides,
  };
}

function expectedHash(parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex');
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  poolQueryMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('LedgerError', () => {
  it('is an Error with the LedgerError name, message and cause', () => {
    const cause = new Error('root');
    const err = new LedgerError('boom', cause);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(LedgerError);
    expect(err.name).toBe('LedgerError');
    expect(err.message).toBe('boom');
    expect(err.cause).toBe(cause);
  });

  it('leaves cause undefined when none is supplied', () => {
    expect(new LedgerError('plain').cause).toBeUndefined();
  });
});

describe('recordEntry', () => {
  it('inserts with parameters in column order and returns the mapped row', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [rowFor()] });

    const entry = await recordEntry({
      transactionId: 'tx_1',
      accountId: 'asset_cash',
      entryType: 'debit',
      amount: '10.00',
      currency: 'USDC',
      description: 'desc',
      referenceType: 'transaction',
      referenceId: 'tx_1',
    });

    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain('INSERT INTO ledger_entries');
    expect(params).toEqual([
      expect.any(String),
      'tx_1',
      'asset_cash',
      'debit',
      '10.00',
      'USDC',
      'desc',
      'transaction',
      'tx_1',
      expectedHash(['tx_1', 'asset_cash', 'debit', '10.00', 'USDC', 'transaction', 'tx_1']),
      FIXED_NOW,
    ]);
    expect(entry).toEqual({
      id: 'row-1',
      transactionId: 'tx_1',
      accountId: 'asset_cash',
      entryType: 'debit',
      amount: '10.00',
      currency: 'USDC',
      description: 'desc',
      referenceType: 'transaction',
      referenceId: 'tx_1',
      entryHash: 'hash-1',
      createdAt: FIXED_NOW,
    });
  });

  it('writes NULL for every optional field that is omitted', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [
        rowFor({
          transaction_id: null,
          description: null,
          reference_type: null,
          reference_id: null,
        }),
      ],
    });

    const entry = await recordEntry({
      accountId: 'asset_cash',
      entryType: 'credit',
      amount: '1',
      currency: 'USDC',
    });

    const params = poolQueryMock.mock.calls[0][1];
    expect(params[1]).toBeNull();
    expect(params[6]).toBeNull();
    expect(params[7]).toBeNull();
    expect(params[8]).toBeNull();
    expect(entry.transactionId).toBeUndefined();
    expect(entry.description).toBeUndefined();
    expect(entry.referenceType).toBeUndefined();
    expect(entry.referenceId).toBeUndefined();
  });

  it('hashes an omitted optional field the same as an explicit empty string', async () => {
    poolQueryMock.mockResolvedValue({ rows: [rowFor()] });

    await recordEntry({ accountId: 'a', entryType: 'debit', amount: '1', currency: 'USDC' });
    await recordEntry({
      transactionId: '',
      accountId: 'a',
      entryType: 'debit',
      amount: '1',
      currency: 'USDC',
      referenceType: '',
      referenceId: '',
    });

    const omittedHash = poolQueryMock.mock.calls[0][1][9];
    const emptyHash = poolQueryMock.mock.calls[1][1][9];
    expect(omittedHash).toBe(emptyHash);
    expect(omittedHash).toBe(expectedHash(['', 'a', 'debit', '1', 'USDC', '', '']));
  });

  it('produces a different hash when the amount changes', async () => {
    poolQueryMock.mockResolvedValue({ rows: [rowFor()] });
    const base = { accountId: 'a', entryType: 'debit' as const, currency: 'USDC' };

    await recordEntry({ ...base, amount: '1.00' });
    await recordEntry({ ...base, amount: '1.01' });

    expect(poolQueryMock.mock.calls[0][1][9]).not.toBe(poolQueryMock.mock.calls[1][1][9]);
  });

  it('maps a duplicate entry_hash violation to a LedgerError with the duplicate message', async () => {
    const pgErr = { code: '23505', constraint: 'ledger_entries_entry_hash_key' };
    poolQueryMock.mockRejectedValueOnce(pgErr);

    const promise = recordEntry({
      accountId: 'a',
      entryType: 'debit',
      amount: '1',
      currency: 'USDC',
    });

    await expect(promise).rejects.toBeInstanceOf(LedgerError);
    await expect(promise).rejects.toThrow('Duplicate ledger entry detected');
  });

  it('does not treat a unique violation on another constraint as a duplicate', async () => {
    poolQueryMock.mockRejectedValueOnce({ code: '23505', constraint: 'ledger_entries_pkey' });

    await expect(
      recordEntry({ accountId: 'a', entryType: 'debit', amount: '1', currency: 'USDC' }),
    ).rejects.toThrow('Failed to record ledger entry');
  });

  it('does not treat a non-23505 error on the hash constraint as a duplicate', async () => {
    poolQueryMock.mockRejectedValueOnce({ code: '23503', constraint: 'entry_hash_fk' });

    await expect(
      recordEntry({ accountId: 'a', entryType: 'debit', amount: '1', currency: 'USDC' }),
    ).rejects.toThrow('Failed to record ledger entry');
  });

  it('treats a unique violation with no constraint name as a generic failure', async () => {
    poolQueryMock.mockRejectedValueOnce({ code: '23505' });

    await expect(
      recordEntry({ accountId: 'a', entryType: 'debit', amount: '1', currency: 'USDC' }),
    ).rejects.toThrow('Failed to record ledger entry');
  });

  it('wraps unknown failures and preserves the original cause', async () => {
    const boom = new Error('connection reset');
    poolQueryMock.mockRejectedValueOnce(boom);

    const err = await recordEntry({
      accountId: 'a',
      entryType: 'debit',
      amount: '1',
      currency: 'USDC',
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LedgerError);
    expect((err as LedgerError).message).toBe('Failed to record ledger entry');
    expect((err as LedgerError).cause).toBe(boom);
  });
});

describe('recordDoubleEntry', () => {
  it('writes the debit first and the credit second, returning both in order', async () => {
    poolQueryMock
      .mockResolvedValueOnce({ rows: [rowFor({ id: 'd-1', entry_type: 'debit' })] })
      .mockResolvedValueOnce({ rows: [rowFor({ id: 'c-1', entry_type: 'credit' })] });

    const base = { accountId: 'a', amount: '5', currency: 'USDC' };
    const [debit, credit] = await recordDoubleEntry(
      { ...base, transactionId: 'tx_9' },
      { ...base, transactionId: 'tx_9' },
    );

    expect(poolQueryMock).toHaveBeenCalledTimes(2);
    expect(poolQueryMock.mock.calls[0][1][3]).toBe('debit');
    expect(poolQueryMock.mock.calls[1][1][3]).toBe('credit');
    expect(debit.id).toBe('d-1');
    expect(credit.id).toBe('c-1');
  });

  it('propagates a failure on the credit insert as a LedgerError', async () => {
    poolQueryMock
      .mockResolvedValueOnce({ rows: [rowFor()] })
      .mockRejectedValueOnce(new Error('credit failed'));

    const base = { accountId: 'a', amount: '5', currency: 'USDC' };
    await expect(recordDoubleEntry(base, base)).rejects.toThrow('Failed to record ledger entry');
  });
});

describe('recordFeeCapture', () => {
  it('books the fee as a receivable debit and a revenue credit', async () => {
    poolQueryMock
      .mockResolvedValueOnce({ rows: [rowFor({ entry_type: 'debit' })] })
      .mockResolvedValueOnce({ rows: [rowFor({ entry_type: 'credit' })] });

    await recordFeeCapture('tx_fee', '0.50', 'USDC', 'bridge');

    const debitParams = poolQueryMock.mock.calls[0][1];
    const creditParams = poolQueryMock.mock.calls[1][1];

    expect(debitParams[2]).toBe('asset_fees_receivable');
    expect(debitParams[3]).toBe('debit');
    expect(debitParams[4]).toBe('0.50');
    expect(debitParams[5]).toBe('USDC');
    expect(debitParams[6]).toBe('bridge fee charged for transaction tx_fee');
    expect(debitParams[7]).toBe('transaction');
    expect(debitParams[8]).toBe('tx_fee');

    expect(creditParams[2]).toBe('revenue_fees');
    expect(creditParams[3]).toBe('credit');
    expect(creditParams[4]).toBe('0.50');
    expect(creditParams[6]).toBe('bridge fee revenue from transaction tx_fee');
  });

  it('uses the supplied fee type in both descriptions', async () => {
    poolQueryMock.mockResolvedValue({ rows: [rowFor()] });

    await recordFeeCapture('tx_p', '1', 'NGN', 'payout');

    expect(poolQueryMock.mock.calls[0][1][6]).toContain('payout fee');
    expect(poolQueryMock.mock.calls[1][1][6]).toContain('payout fee');
  });
});

describe('getEntriesByTransaction', () => {
  it('queries by transaction id ordered oldest first and maps rows', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [rowFor({ id: 'e1' }), rowFor({ id: 'e2', entry_type: 'credit' })],
    });

    const entries = await getEntriesByTransaction('tx_1');

    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain('WHERE transaction_id = $1');
    expect(sql).toContain('ORDER BY created_at ASC');
    expect(params).toEqual(['tx_1']);
    expect(entries.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(entries[1].entryType).toBe('credit');
  });

  it('wraps query failures in a LedgerError', async () => {
    poolQueryMock.mockRejectedValueOnce(new Error('db down'));

    await expect(getEntriesByTransaction('tx_1')).rejects.toThrow(
      'Failed to get ledger entries for transaction',
    );
  });
});

describe('getEntriesByAccount', () => {
  it('defaults to limit 100 and offset 0 and orders newest first', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [] });

    await getEntriesByAccount('asset_cash');

    const [sql, params] = poolQueryMock.mock.calls[0];
    expect(sql).toContain('WHERE account_id = $1');
    expect(sql).toContain('ORDER BY created_at DESC');
    expect(sql).toContain('LIMIT $2 OFFSET $3');
    expect(params).toEqual(['asset_cash', 100, 0]);
  });

  it('passes an explicit limit and offset through unchanged', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [] });

    await getEntriesByAccount('asset_cash', 25, 50);

    expect(poolQueryMock.mock.calls[0][1]).toEqual(['asset_cash', 25, 50]);
  });

  it('maps returned rows to entries', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [rowFor({ id: 'x', created_at: '42' })] });

    const [entry] = await getEntriesByAccount('asset_cash');

    expect(entry.id).toBe('x');
    expect(entry.createdAt).toBe(42);
  });

  it('wraps query failures in a LedgerError', async () => {
    poolQueryMock.mockRejectedValueOnce(new Error('timeout'));

    await expect(getEntriesByAccount('asset_cash')).rejects.toThrow(
      'Failed to get ledger entries for account',
    );
  });
});

describe('verifyBalances', () => {
  it('returns debits, credits and their difference as strings', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: '150.5', total_credits: '50.25' }],
    });

    const result = await verifyBalances('asset_cash');

    expect(poolQueryMock.mock.calls[0][1]).toEqual(['asset_cash']);
    expect(result).toEqual({ debits: '150.5', credits: '50.25', balance: '100.25' });
  });

  it('reports a negative balance when credits exceed debits', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: '10', total_credits: '25' }],
    });

    const result = await verifyBalances('liability_payables');

    expect(result.balance).toBe('-15');
  });

  it('reports zero for an account with no entries', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: 0, total_credits: 0 }],
    });

    expect(await verifyBalances('empty')).toEqual({ debits: '0', credits: '0', balance: '0' });
  });

  it('wraps query failures in a LedgerError', async () => {
    poolQueryMock.mockRejectedValueOnce(new Error('db down'));

    await expect(verifyBalances('asset_cash')).rejects.toThrow('Failed to verify balances');
  });
});

describe('verifyAllAccountsBalanced', () => {
  it('reports balanced when total debits equal total credits', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: '100.50', total_credits: '100.5' }],
    });

    expect(await verifyAllAccountsBalanced()).toEqual({
      balanced: true,
      totalDebits: '100.50',
      totalCredits: '100.5',
      difference: '0',
    });
  });

  it('reports unbalanced with the signed difference when debits exceed credits', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: '10', total_credits: '9.5' }],
    });

    const result = await verifyAllAccountsBalanced();

    expect(result.balanced).toBe(false);
    expect(result.difference).toBe('0.5');
  });

  it('reports unbalanced with a negative difference when credits exceed debits', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: '9', total_credits: '10' }],
    });

    const result = await verifyAllAccountsBalanced();

    expect(result.balanced).toBe(false);
    expect(result.difference).toBe('-1');
  });

  it('queries all entries without an account filter', async () => {
    poolQueryMock.mockResolvedValueOnce({
      rows: [{ total_debits: 0, total_credits: 0 }],
    });

    await verifyAllAccountsBalanced();

    expect(poolQueryMock.mock.calls[0][0]).not.toContain('WHERE');
  });

  it('wraps query failures in a LedgerError', async () => {
    poolQueryMock.mockRejectedValueOnce(new Error('db down'));

    await expect(verifyAllAccountsBalanced()).rejects.toThrow(
      'Failed to verify all accounts balanced',
    );
  });
});

describe('seedStandardAccounts', () => {
  it('seeds the nine standard accounts in one idempotent multi-row insert', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [] });

    await seedStandardAccounts();

    const [sql, values] = poolQueryMock.mock.calls[0];
    expect(sql).toContain('INSERT INTO ledger_accounts');
    expect(sql).toContain('ON CONFLICT (id) DO NOTHING');
    // 9 accounts x 7 bound values each.
    expect(values).toHaveLength(63);
    expect(values[0]).toBe('asset_cash');
    expect(values[1]).toBe('1000');
    expect(values[6]).toBe(FIXED_NOW);
    expect(values[56]).toBe('expense_payout_costs');
    expect(values[57]).toBe('5100');
  });

  it('seeds the exact chart of accounts (id, code, name, type, category, description)', async () => {
    poolQueryMock.mockResolvedValueOnce({ rows: [] });

    await seedStandardAccounts();

    const values = poolQueryMock.mock.calls[0][1] as unknown[];
    const rows = [];
    for (let i = 0; i < 9; i++) {
      const base = i * 7;
      rows.push({
        id: values[base],
        code: values[base + 1],
        name: values[base + 2],
        type: values[base + 3],
        category: values[base + 4],
        description: values[base + 5],
        createdAt: values[base + 6],
      });
    }

    expect(rows).toEqual([
      {
        id: 'asset_cash',
        code: '1000',
        name: 'Cash',
        type: 'asset',
        category: 'current_assets',
        description: 'Cash and cash equivalents',
        createdAt: FIXED_NOW,
      },
      {
        id: 'asset_fees_receivable',
        code: '1100',
        name: 'Fees Receivable',
        type: 'asset',
        category: 'receivables',
        description: 'Unsettled fee receivables',
        createdAt: FIXED_NOW,
      },
      {
        id: 'liability_payables',
        code: '2000',
        name: 'Settlement Payables',
        type: 'liability',
        category: 'current_liabilities',
        description: 'Pending settlement amounts',
        createdAt: FIXED_NOW,
      },
      {
        id: 'equity_retained',
        code: '3000',
        name: 'Retained Earnings',
        type: 'equity',
        category: 'equity',
        description: 'Retained earnings',
        createdAt: FIXED_NOW,
      },
      {
        id: 'revenue_fees',
        code: '4000',
        name: 'Fee Revenue',
        type: 'revenue',
        category: 'operating_revenue',
        description: 'Transaction fee revenue',
        createdAt: FIXED_NOW,
      },
      {
        id: 'revenue_bridge_fees',
        code: '4100',
        name: 'Bridge Fee Revenue',
        type: 'revenue',
        category: 'operating_revenue',
        description: 'Bridge fee revenue',
        createdAt: FIXED_NOW,
      },
      {
        id: 'revenue_payout_fees',
        code: '4200',
        name: 'Payout Fee Revenue',
        type: 'revenue',
        category: 'operating_revenue',
        description: 'Payout fee revenue',
        createdAt: FIXED_NOW,
      },
      {
        id: 'expense_bridge_costs',
        code: '5000',
        name: 'Bridge Costs',
        type: 'expense',
        category: 'operating_expenses',
        description: 'Cost of bridge transactions',
        createdAt: FIXED_NOW,
      },
      {
        id: 'expense_payout_costs',
        code: '5100',
        name: 'Payout Costs',
        type: 'expense',
        category: 'operating_expenses',
        description: 'Cost of payout processing',
        createdAt: FIXED_NOW,
      },
    ]);
  });
});
