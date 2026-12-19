/**
 * Tests for #1694 — field encryption key handling.
 *
 * Covers: versioned format, authenticated version binding, legacy (v1) read
 * compatibility, rotation from legacy rows, and fail-closed key handling.
 */

import * as crypto from 'crypto';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { encryptField, decryptField, isEncrypted, rotateFieldEncryption } from '@/lib/security';

const OLD_KEY = '0x' + 'aa'.repeat(32);
const NEW_KEY = '0x' + 'bb'.repeat(32);

/** Produce a legacy format-"1" value exactly as the previous release did. */
function legacyV1Encrypt(plaintext: string, rawHexKey: string): string {
  const key = Buffer.from(rawHexKey.slice(2), 'hex');
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `1:${Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64')}`;
}

describe('field encryption format', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.ENCRYPTION_KEY = OLD_KEY;
  });

  afterEach(() => {
    delete process.env.ENCRYPTION_KEY;
    process.env.NODE_ENV = originalNodeEnv;
  });

  it('writes new values with format version 2', () => {
    expect(encryptField('hello').startsWith('2:')).toBe(true);
  });

  it('reads legacy format-1 values written by the previous release', () => {
    const legacy = legacyV1Encrypt('1234567890', OLD_KEY);
    expect(isEncrypted(legacy)).toBe(true);
    expect(decryptField(legacy)).toBe('1234567890');
  });

  it('rejects a value whose version prefix was swapped (version is authenticated)', () => {
    // A v2 payload relabelled as v1 must not decrypt: v2 binds its version as AAD.
    const v2 = encryptField('secret');
    const relabelled = '1:' + v2.slice(2);
    expect(() => decryptField(relabelled)).toThrow();
  });

  it('rejects a truncated payload with a clear error', () => {
    expect(() => decryptField('2:' + Buffer.alloc(10).toString('base64'))).toThrow(/truncated/);
  });

  it('caches derived keys so repeated calls stay fast', () => {
    const start = Date.now();
    for (let i = 0; i < 200; i++) {
      decryptField(encryptField(`value-${i}`));
    }
    // 200 uncached PBKDF2 runs would take far longer than this bound.
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});

describe('key handling', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    delete process.env.ENCRYPTION_KEY;
    delete process.env.NEW_ENCRYPTION_KEY;
    process.env.NODE_ENV = originalNodeEnv;
  });

  it('fails closed outside the test environment when no key is configured', () => {
    delete process.env.ENCRYPTION_KEY;
    process.env.NODE_ENV = 'development';
    expect(() => encryptField('x')).toThrow(/ENCRYPTION_KEY is not set/);
  });

  it('fails closed in production when no key is configured', () => {
    delete process.env.ENCRYPTION_KEY;
    process.env.NODE_ENV = 'production';
    expect(() => encryptField('x')).toThrow(/ENCRYPTION_KEY is not set/);
  });

  it('rejects a 0x-hex key that is not 32 bytes', () => {
    process.env.ENCRYPTION_KEY = '0x' + 'aa'.repeat(16);
    expect(() => encryptField('x')).toThrow(/32 bytes/);
  });

  it('does not decrypt with a key that is not the one used to encrypt', () => {
    process.env.ENCRYPTION_KEY = OLD_KEY;
    const cipher = encryptField('secret');
    process.env.ENCRYPTION_KEY = NEW_KEY;
    expect(() => decryptField(cipher)).toThrow();
  });
});

describe('rotation from legacy rows', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = OLD_KEY;
    process.env.NEW_ENCRYPTION_KEY = NEW_KEY;
  });

  afterEach(() => {
    delete process.env.ENCRYPTION_KEY;
    delete process.env.NEW_ENCRYPTION_KEY;
  });

  it('migrates legacy format-1 rows to format 2 under the new key', () => {
    const rows = [{ beneficiary: { accountName: legacyV1Encrypt('Alice', OLD_KEY) } }];

    const result = rotateFieldEncryption(rows, ['beneficiary.accountName']);
    expect(result).toMatchObject({ rotated: 1, failed: 0, skipped: 0 });

    const migrated = (rows[0].beneficiary as { accountName: string }).accountName;
    expect(migrated.startsWith('2:')).toBe(true);

    process.env.ENCRYPTION_KEY = NEW_KEY;
    expect(decryptField(migrated)).toBe('Alice');
  });

  it('counts a field whose path does not exist as skipped, not failed', () => {
    const rows = [{ beneficiary: {} as Record<string, unknown> }];
    const result = rotateFieldEncryption(rows, ['beneficiary.accountName.deep']);
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);
  });

  it('reports a tampered row as failed and leaves the batch going', () => {
    const good = encryptField('good');
    const bad = '2:' + Buffer.alloc(40, 1).toString('base64');
    const rows = [{ accountIdentifier: bad }, { accountIdentifier: good }];

    const result = rotateFieldEncryption(rows, ['accountIdentifier']);
    expect(result.failed).toBe(1);
    expect(result.rotated).toBe(1);
    expect(result.errors[0]).toMatch(/accountIdentifier/);
  });
});
